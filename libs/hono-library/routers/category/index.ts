import { zValidator } from '@hono/zod-validator'
import { Hono } from 'hono'
import type Env from '../../env'
import model from './zod'

export default new Hono<Env>().basePath('/__PACKAGE_NAME__/category')
  .get('/list', async c => c.json(await c.env.category.list()))
  .post('/create', zValidator('json', model.omit({ id: true })), async c =>
    c.json(await c.env.category.create(c.req.valid('json')), 201))
