// test/nuxt2/plugins/newk.client.js

const Newk = require('newk')

export default (context, inject) => {
  inject('Newk', Newk)
}
