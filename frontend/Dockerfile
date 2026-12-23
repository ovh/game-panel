ARG NODE_IMAGE=node:24-alpine3.24
ARG NGINX_IMAGE=nginxinc/nginx-unprivileged:1.31-alpine3.24

FROM ${NODE_IMAGE} AS build
WORKDIR /app
COPY frontend/package*.json frontend/
RUN cd frontend && npm ci
COPY frontend frontend
ARG VITE_DB_API_BASE_URL
ENV VITE_DB_API_BASE_URL=${VITE_DB_API_BASE_URL}
RUN cd frontend && npm run build

FROM ${NGINX_IMAGE}
COPY --from=build /app/frontend/dist /usr/share/nginx/html
EXPOSE 8080
HEALTHCHECK --interval=15s --timeout=3s --retries=3 CMD wget -qO- http://127.0.0.1:8080/ >/dev/null || exit 1
