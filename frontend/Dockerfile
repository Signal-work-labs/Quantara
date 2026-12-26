# Build the static bundle
FROM node:26-alpine@sha256:5f34ae846dc28d3666d2929d94301a3cf79ca946c36f467525ee869dfb171e33 AS build
WORKDIR /app
# Verify the exact npm package archive before installing the locked build tool.
RUN npm pack pnpm@9.15.9 --registry https://registry.npmjs.org/ --ignore-scripts --pack-destination /tmp --fetch-retries=2 --fetch-timeout=20000 \
    && node -e 'const {readFileSync}=require("node:fs"); const {createHash}=require("node:crypto"); if ("sha512-"+createHash("sha512").update(readFileSync(process.argv[1])).digest("base64")!==process.argv[2]) process.exit(1)' /tmp/pnpm-9.15.9.tgz sha512-aARhQYk8ZvrQHAeSMRKOmvuJ74fiaR1p5NQO7iKJiClf1GghgbrlW1hBjDolO95lpQXsfF+UA+zlzDzTfc8lMQ== \
    && npm install --global --offline --ignore-scripts --no-fund --no-audit /tmp/pnpm-9.15.9.tgz \
    && rm /tmp/pnpm-9.15.9.tgz
COPY package.json pnpm-lock.yaml ./
RUN pnpm install --frozen-lockfile
COPY . .
# Baked in at build time; the browser calls the API directly
ARG VITE_API_BASE_URL=http://localhost:8000/api/v1
ENV VITE_API_BASE_URL=$VITE_API_BASE_URL
# The site's address for the public pages' canonical links and sitemap (site/build.mjs); unset leaves them relative
ARG PUBLIC_SITE_URL=
ENV PUBLIC_SITE_URL=$PUBLIC_SITE_URL
RUN pnpm build

# Serve it
FROM nginx:1.30.7-alpine@sha256:caf4e1e032a20f9c3c5e28fc7f25ffd768ad8677b4975c54193075997b3a97e3
# The pinned base lags Alpine 3.24 security revisions. Require vendor-fixed
# packages even when an upstream nginx base rebuild has not been published.
RUN apk add --no-cache 'busybox>=1.37.0-r35' 'busybox-binsh>=1.37.0-r35' \
    'ssl_client>=1.37.0-r35' 'libcrypto3>=3.5.10-r0' 'libssl3>=3.5.10-r0' \
    'libxml2>=2.13.9-r5'
COPY nginx.conf /etc/nginx/conf.d/default.conf
COPY --from=build /app/dist /usr/share/nginx/html
EXPOSE 80
