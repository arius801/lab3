FROM node:24-alpine AS runtime
ENV NODE_ENV=production
WORKDIR /app
COPY package*.json ./
RUN npm ci --omit=dev
COPY scripts ./scripts
COPY src ./src
RUN npm run build && npm cache clean --force
USER node
EXPOSE 3003
CMD ["npm", "start"]
