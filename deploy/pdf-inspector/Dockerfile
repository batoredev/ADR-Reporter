FROM node:24-bookworm-slim AS build
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --ignore-scripts --no-audit --no-fund
COPY scripts/pdf-inspector.ts ./scripts/
COPY src/server/pdf ./src/server/pdf
RUN ./node_modules/.bin/esbuild scripts/pdf-inspector.ts --bundle --platform=node --target=node24 --outfile=inspector.cjs

FROM node:24-bookworm-slim
WORKDIR /app
COPY --from=build /app/inspector.cjs ./
COPY --from=build /app/src/server/pdf/inspect-worker.mts /app/src/server/pdf/inspection-limits.mjs ./src/server/pdf/
COPY --from=build /app/node_modules/pdf-lib ./node_modules/pdf-lib
COPY --from=build /app/node_modules/@pdf-lib ./node_modules/@pdf-lib
COPY --from=build /app/node_modules/pako ./node_modules/pako
COPY --from=build /app/node_modules/tslib ./node_modules/tslib
ENV PDF_INSPECTOR_HOST=0.0.0.0
USER node
EXPOSE 8327
CMD ["node","inspector.cjs"]
