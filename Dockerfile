FROM node:24-alpine

WORKDIR /app
ENV NODE_ENV=production
ENV DATABASE_PATH=/data/app.db

COPY package.json server.js ./
COPY public ./public
COPY scripts ./scripts

RUN mkdir -p /data && chown -R node:node /app /data
USER node

EXPOSE 3000
VOLUME ["/data"]
CMD ["node", "server.js"]
