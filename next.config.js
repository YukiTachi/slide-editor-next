/** @type {import('next').NextConfig} */
const nextConfig = {
  // 静的エクスポートを有効化（Nginx環境で使用する場合）
  output: 'export',

  // /privacy, /terms を privacy/index.html の形で出力し、Nginx の設定に依らず / 付き URL で開けるようにする
  trailingSlash: true,
  
  // 画像最適化設定
  images: {
    unoptimized: true, // 静的エクスポート時は必要
  },
  
  // React 19のStrict Modeはデフォルトで有効
  reactStrictMode: true,

  // next dev がプロジェクト直下に AGENTS.md を自動生成するのを止める（Next.js 16.3+）
  agentRules: false,
}

module.exports = nextConfig

