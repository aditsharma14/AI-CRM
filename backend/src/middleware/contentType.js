// @ts-check
// Refuses a request whose Content-Type header is not a valid media type, before body parsing: body-parser throws a plain
// TypeError on `Content-Type: ;`, which would be a 500 (found by Schemathesis, docs/testing.md). A request with no
// Content-Type, or a valid one with or without parameters, passes.
import { AppError } from '../utils/http.js'

const TOKEN = "[!#$%&'*+.^_`|~0-9A-Za-z-]+"
const PARAM = `\\s*;\\s*${TOKEN}=(?:${TOKEN}|"(?:[^"\\\\]|\\\\.)*")`
const MEDIA_TYPE = new RegExp(`^\\s*${TOKEN}/${TOKEN}(?:${PARAM})*\\s*;?\\s*$`)

/** @type {import('express').RequestHandler} */
export function validContentType(req, res, next) {
  const type = req.headers['content-type']
  if (type === undefined || MEDIA_TYPE.test(type)) return next()
  next(new AppError(415, 'UNSUPPORTED_MEDIA_TYPE', 'Content-Type: not a valid media type.'))
}
