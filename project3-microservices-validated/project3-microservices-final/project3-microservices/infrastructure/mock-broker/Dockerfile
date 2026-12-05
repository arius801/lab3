FROM node:24-alpine
ENV NODE_ENV=production
WORKDIR /app
COPY package*.json ./
COPY scripts ./scripts
COPY src ./src
RUN npm run build && npm cache clean --force
USER node
EXPOSE 3100
CMD ["npm", "start"]
