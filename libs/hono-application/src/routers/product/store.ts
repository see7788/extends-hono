import { randomUUID } from 'node:crypto'
import type { z } from 'zod'
import type { ImmerStateCreator } from 'zustand-lib/immerStateCreator'
import type model from './zod.ts'

type Model = z.infer<typeof model>
type Create = Omit<Model, 'id'>

const product: ImmerStateCreator<{
  product: Record<string, Model>
  productActions: { create(data: Create): Model }
}> = set => ({
  product: {},
  productActions: {
    create(data) {
      const item = { ...data, id: randomUUID() }
      set(s => { s.product[item.id] = item })
      return item
    },
  },
})

export default product
