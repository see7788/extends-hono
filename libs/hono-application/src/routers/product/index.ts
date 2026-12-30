import { Hono } from 'hono'
import { zValidator } from '@hono/zod-validator'
import store from '../../store.ts'
import model from './zod.ts'

export default new Hono().basePath('/product')
  .get('/list', c => c.json(Object.values(store.getState().product)))
  .post('/create', zValidator('json', model.omit({ id: true })), c => {
    const data = c.req.valid('json')
    if (!store.getState().category[data.categoryId]) return c.json({ error: '分类不存在' }, 404)
    return c.json(store.getState().productActions.create(data), 201)
  })
