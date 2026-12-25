import { createRouteHandlers } from '@lontar/react-router'
import config from '../../lontar.config'

const lontar = createRouteHandlers(config, {
  baseURL: process.env.LONTAR_URL ?? 'http://localhost:3000',
})
// Written out: React Router rejects `export const { loader, action } = ...`.
export const loader = lontar.loader
export const action = lontar.action
