FROM node:20-alpine AS build
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci
COPY index.html tsconfig.json vite.config.ts ./
COPY src ./src
RUN npm run build

FROM nginx:1.27-alpine
# nginx runs as the unprivileged `nginx` user, so every path it writes at
# runtime must be owned by that user. The base image keeps nginx.pid in
# /var/run (root-owned) and its entrypoint scripts assume root; both are
# replaced/bypassed below.
RUN mkdir -p /var/cache/nginx /var/log/nginx /tmp/nginx && \
    chown -R nginx:nginx /var/cache/nginx /var/log/nginx /tmp/nginx
COPY nginx.conf /etc/nginx/nginx.conf
COPY --from=build /app/dist /usr/share/nginx/html
RUN chown -R nginx:nginx /usr/share/nginx/html
USER nginx
EXPOSE 8080
ENTRYPOINT []
CMD ["nginx", "-c", "/etc/nginx/nginx.conf"]
HEALTHCHECK --interval=2s --timeout=2s --retries=15 \
  CMD wget -q -O - http://127.0.0.1:8080/ >/dev/null || exit 1
