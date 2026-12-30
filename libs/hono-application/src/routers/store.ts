import type { ImmerStateCreator } from 'zustand-lib/immerStateCreator'
import base from './base/store.ts'
import category from './category/store.ts'
import product from './product/store.ts'

const routers: ImmerStateCreator<
  ReturnType<typeof base> & ReturnType<typeof category> & ReturnType<typeof product>
> = (...args) => ({
  ...base(...args),
  ...category(...args),
  ...product(...args),
})

export default routers
