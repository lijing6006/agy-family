FROM node:22-alpine
WORKDIR /app
COPY package.json ./
COPY src ./src
COPY assets ./assets
ENV PORT=8900 DATA_DIR=/data
EXPOSE 8900
CMD ["node", "src/server.mjs"]
