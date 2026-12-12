import { createMDX } from 'fumadocs-mdx/next';
import { PHASE_DEVELOPMENT_SERVER } from 'next/constants.js';
import { syncChangelog, watchChangelog } from './scripts/changelog/sync-changelog.mjs';

/** @type {import('next').NextConfig} */
const config = {
  output: 'export',
  // Export pages as <route>/index.html: without it each page is both a flat
  // <route>.html file and a <route>/ directory holding router prefetch payloads,
  // and directory-first static servers (nginx) redirect extensionless URLs to a
  // trailing slash that answers 403 because the payload directory has no index.
  trailingSlash: true,
  reactStrictMode: true,
  devIndicators: false,
  images: {
    unoptimized: true,
  },
};

export default function nextConfig(phase) {
  // Generate the page before Fumadocs discovers and compiles the MDX collection.
  syncChangelog();
  if (phase === PHASE_DEVELOPMENT_SERVER) watchChangelog();
  return createMDX()(config);
}
