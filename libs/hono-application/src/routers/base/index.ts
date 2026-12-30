import { Hono } from 'hono'
import store from '../../store'

export default new Hono().basePath('/base')
  .get('/base', c => c.json(store.getState().base.health))
