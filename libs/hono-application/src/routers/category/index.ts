import { Hono } from 'hono'
import { zValidator } from '@hono/zod-validator'
import store from '../../store.ts'
import model from './zod.ts'

export default new Hono().basePath('/category')
  .get('/list', c => c.json(Object.values(store.getState().category)))
  .post('/create', zValidator('json', model.omit({ id: true })), c => {
    const data = c.req.valid('json')
    return c.json(store.getState().categoryActions.create(data), 201)
  })
