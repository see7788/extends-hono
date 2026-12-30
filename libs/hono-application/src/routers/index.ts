import { Hono } from 'hono'
import base from './base'
import category from './category'
import product from './product'

export default new Hono()
  .route('/', base)
  .route('/', category)
  .route('/', product)
