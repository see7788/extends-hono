import { Hono } from 'hono'
import type Env from './env'
import category from './routers/category'

export default new Hono<Env>().route('/', category)
