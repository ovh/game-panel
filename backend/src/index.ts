import { getConfig } from './config.js';
import cors, { type CorsOptions } from 'cors';
import express, { type Application, type Request, type Response } from 'express';
import helmet from 'helmet';
import { createServer } from 'http';
import { WebSocketServer } from 'ws';
import { reconcileDockerHealthToDb, startDockerHealthEventListener, startPeriodicHealthReconcile } from './services/dockerEvents.js';
import { closeDatabase, initializeDatabase } from './database/init.js';
import { ensureRootUserExists } from './database/bootstrap.js';
import { authMiddleware, errorHandler } from './middleware/auth.js';
import authRoutes from './routes/auth.js';
import userRoutes from './routes/users.js';
import serverMembersRoutes from './routes/serverMembers.js';
import serverRoutes from './routes/servers.js';
import systemRoutes from './routes/system.js';
import catalogRoutes from './routes/catalog.js';
import downloadRoutes from './routes/download.js';
import { setupWebSocket } from './websocket/handler.js';
import { getAppVersion } from './utils/appInfo.js';
import { logError, logInfo } from './utils/logger.js';
import { reconcileGamesNetwork } from './utils/docker.js';
import { startLinuxGsmManifestRefreshJob } from './services/linuxGsmManifest.js';
import { startFileTransferCleanupJob } from './services/fileTransfers.js';
import { startDownloadTokenCleanupJob } from './services/downloadTokens.js';
import { startScheduledTaskRunner } from './services/scheduledTasks.js';
import { clearAllServerTransitions } from './services/serverTransitions.js';
import { reconcileStalePanelUpdate } from './services/panelUpdates.js';
import { nowIso } from './utils/time.js';

const { port, frontendUrl, trustProxy } = getConfig();
const API_BODY_LIMIT = '2mb';

const app: Application = express();
const httpServer = createServer(app);
const wss = new WebSocketServer({ server: httpServer, maxPayload: 1024 * 1024 });

function toOrigin(value: string): string | null {
  try {
    return new URL(value).origin;
  } catch {
    return null;
  }
}

const configuredOrigin = toOrigin(frontendUrl);
if (!configuredOrigin) {
  throw new Error('DOMAIN must produce a valid frontend origin');
}
const allowedOrigins = new Set<string>([configuredOrigin]);

let dockerHealthListener: { stop: () => void } | null = null;
let periodicHealthReconcile: { stop: () => void } | null = null;
let linuxGsmRefreshJob: { stop: () => void } | null = null;
let fileTransferCleanupJob: { stop: () => void } | null = null;
let downloadTokenCleanupJob: { stop: () => void } | null = null;
let scheduledTaskRunner: { stop: () => void } | null = null;

const corsOptions: CorsOptions = {
  origin(origin, callback) {
    // Requests like curl/Postman may not send an Origin header.
    if (!origin) return callback(null, true);

    const requestOrigin = toOrigin(origin);
    const isAllowed = !!requestOrigin && allowedOrigins.has(requestOrigin);

    if (isAllowed) return callback(null, true);
    return callback(null, false);
  },
  credentials: true,
  methods: ['GET', 'POST', 'PUT', 'DELETE', 'PATCH'],
  allowedHeaders: ['Content-Type', 'Authorization'],
};

app.set('trust proxy', trustProxy);

app.use(helmet());

// CORS + preflight
app.use(cors(corsOptions));
app.options('*', cors(corsOptions));

// Body parsers
app.use(express.json({ limit: API_BODY_LIMIT }));
app.use(express.urlencoded({ extended: true, limit: API_BODY_LIMIT }));

// /api/auth
app.use('/api/auth', authRoutes);
// /api/download/:token
app.use('/api/download', downloadRoutes);
// /api/users
app.use('/api/users', authMiddleware, userRoutes);
// /api/servers/:id/members
app.use('/api/servers', authMiddleware, serverMembersRoutes);
// /api/servers
app.use('/api/servers', authMiddleware, serverRoutes);
// /api/catalog
app.use('/api/catalog', authMiddleware, catalogRoutes);
// /api/system
app.use('/api/system', authMiddleware, systemRoutes);

// GET /api/health
app.get('/api/health', (_req: Request, res: Response) => {
  res.json({ status: 'healthy', timestamp: nowIso() });
});

// GET /api/version
app.get('/api/version', (_req: Request, res: Response) => {
  const { instanceId } = getConfig();
  res.json({
    version: getAppVersion(),
    instanceId,
  });
});

// 404 handler
app.use((_req: Request, res: Response) => {
  res.status(404).json({ error: 'Not found' });
});

// Central error handler
app.use(errorHandler);

// WebSocket server
const wsController = setupWebSocket(wss);


// Bootstraps the app: database init + HTTP server start.
async function startServer(): Promise<void> {
  try {
    logInfo('APP', 'Initializing database...');
    await initializeDatabase();
    await ensureRootUserExists();
    logInfo('APP', 'Database initialized');

    // Sync current Docker health -> DB once at boot
    await reconcileDockerHealthToDb();

    // Make sure the games network exists and every game container sits on it
    await reconcileGamesNetwork().catch((error) => {
      logError('APP:STARTUP:GAMES_NETWORK', error);
    });

    // Clear a panel update job left dangling by an interrupted updater
    await reconcileStalePanelUpdate().catch((error) => {
      logError('APP:STARTUP:PANEL_UPDATE_RECONCILE', error);
    });

    // Then listen to live Docker health changes
    dockerHealthListener = startDockerHealthEventListener();
    periodicHealthReconcile = startPeriodicHealthReconcile();
    linuxGsmRefreshJob = startLinuxGsmManifestRefreshJob();
    fileTransferCleanupJob = startFileTransferCleanupJob();
    downloadTokenCleanupJob = startDownloadTokenCleanupJob();
    scheduledTaskRunner = startScheduledTaskRunner();

    httpServer.listen(port, () => {
      logInfo('APP', 'Game Panel backend listening on port ' + port);
    });
  } catch (error) {
    logError('APP:STARTUP', error);
    process.exit(1);
  }
}

// Gracefully closes the HTTP server and exits the process.
let shuttingDown = false;
const SHUTDOWN_TIMEOUT_MS = 10_000;

async function shutdownApp(reason: string, exitCode = 0): Promise<void> {
  if (shuttingDown) return;
  shuttingDown = true;

  logInfo('APP', `${reason} received, shutting down gracefully...`);

  const forceExitTimer = setTimeout(() => {
    logError('APP:SHUTDOWN', new Error(`Graceful shutdown timed out after ${SHUTDOWN_TIMEOUT_MS}ms`));
    process.exit(1);
  }, SHUTDOWN_TIMEOUT_MS);
  forceExitTimer.unref();

  try {
    // 1) Stop background listeners, jobs, and active server transitions
    dockerHealthListener?.stop();
    periodicHealthReconcile?.stop();
    linuxGsmRefreshJob?.stop();
    fileTransferCleanupJob?.stop();
    downloadTokenCleanupJob?.stop();
    scheduledTaskRunner?.stop();
    clearAllServerTransitions();

    // 2) Close WebSocket clients, stop pollers/heartbeat, then close WS server
    wss.clients.forEach((ws) => {
      try {
        ws.close(1001, 'Server shutting down');
      } catch {
        // Ignore close errors from already-closed sockets.
      }
    });

    wsController.stop();
    await new Promise<void>((resolve) => wss.close(() => resolve()));

    // 3) Stop accepting new HTTP connections and close existing ones
    httpServer.closeAllConnections?.();
    await new Promise<void>((resolve) => httpServer.close(() => resolve()));

    // 4) Close DB connection (if you keep a singleton)
    await closeDatabase();

    clearTimeout(forceExitTimer);
    logInfo('APP', 'Server closed');
    process.exit(exitCode);
  } catch (err) {
    clearTimeout(forceExitTimer);
    logError('APP:SHUTDOWN', err);
    process.exit(1);
  }
}

function setupGracefulShutdown(): void {
  process.on('SIGTERM', () => void shutdownApp('SIGTERM', 0));
  process.on('SIGINT', () => void shutdownApp('SIGINT', 0));
}

setupGracefulShutdown();
function registerGlobalErrorHandlers(): void {
  process.on('unhandledRejection', (reason) => {
    logError('APP:UNHANDLED_REJECTION', reason);
  });

  process.on('uncaughtException', (error) => {
    logError('APP:UNCAUGHT_EXCEPTION', error);
    void shutdownApp('uncaughtException', 1);
  });
}

registerGlobalErrorHandlers();
startServer();
