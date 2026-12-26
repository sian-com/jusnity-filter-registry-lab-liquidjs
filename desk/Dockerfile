FROM node:22-alpine

WORKDIR /app
COPY server.js reply.js ./
RUN mkdir -p /app/data

EXPOSE 8000
CMD ["node", "server.js"]
