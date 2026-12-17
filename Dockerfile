FROM node:22-slim
WORKDIR /lane
COPY package*.json ./
COPY apps/server/package.json apps/server/package.json
COPY apps/web/package.json apps/web/package.json
COPY packages/lane-core/package.json packages/lane-core/package.json
COPY simulator/package.json simulator/package.json
RUN npm ci --ignore-scripts
COPY apps/server/src apps/server/src
COPY packages/lane-core/src packages/lane-core/src
COPY simulator/scenarios simulator/scenarios
ENV NODE_ENV=production
USER node
CMD ["npm","run","server"]
