FROM node:22-slim

# 봇이 변경 제안 브랜치를 만들 때 git 을 씁니다.
RUN apt-get update \
  && apt-get install -y --no-install-recommends git ca-certificates \
  && rm -rf /var/lib/apt/lists/*

WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev
COPY . .
RUN mkdir -p state work && chown node:node state work

USER node
ENV NODE_ENV=production
# 스레드 ↔ 대화 연결 기록. 볼륨을 붙이면 재시작해도 대화가 이어집니다.
VOLUME ["/app/state"]
CMD ["node", "src/index.ts"]
