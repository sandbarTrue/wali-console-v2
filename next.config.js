/** @type {import('next').NextConfig} */
const nextConfig = {
  // output: 'export' removed - it disables API routes
  basePath: '/dash',
  trailingSlash: true,
  images: {
    unoptimized: true,
  },
}
module.exports = nextConfig
