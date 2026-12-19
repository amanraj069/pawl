// A static export, read only, served from GitHub Pages under the repo's path.
import { fileURLToPath } from "node:url";

const basePath = process.env.PAGES_BASE_PATH ?? "";

/** @type {import("next").NextConfig} */
const config = {
  output: "export",
  basePath,
  trailingSlash: true,
  images: { unoptimized: true },
  poweredByHeader: false,
  // The data module's types live in the Pawl repo one folder up.
  outputFileTracingRoot: fileURLToPath(new URL("..", import.meta.url)),
  reactStrictMode: true,
  eslint: { ignoreDuringBuilds: true },
};

export default config;
