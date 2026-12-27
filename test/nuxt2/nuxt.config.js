// test/nuxt2/nuxt.config.js

module.exports = {
  ssr: false,
  target: 'static',
  telemetry: false,
  head: {
    title: 'Newk Nuxt 2 Fixture',
    meta: [
      {
        charset: 'utf-8',
      },
      {
        name: 'viewport',
        content:
          'width=device-width, initial-scale=1',
      },
    ],
    script: [
      {
        src:
          'https://cdn.jsdelivr.net/npm/' +
          'nkn-sdk@1.3.6/dist/nkn.min.js',
      },
    ],
  },
  plugins: [
    '~/plugins/newk.client.js',
  ],
  build: {
    extractCSS: false,
  },
}
