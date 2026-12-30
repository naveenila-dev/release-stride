import type { APIGatewayProxyHandlerV2 } from 'aws-lambda';
import { api } from './api.js';
import { config } from './config.js';
export const handler: APIGatewayProxyHandlerV2 = async (event) => {
  const c = await config();
  process.env.APP_URL = c.appUrl || 'https://setup.invalid';
  const headers = new Headers();
  for (const [key, value] of Object.entries(event.headers))
    if (value) headers.set(key, value);
  if (event.cookies) headers.set('cookie', event.cookies.join('; '));
  const url = new URL(
    event.rawPath + (event.rawQueryString ? '?' + event.rawQueryString : ''),
    process.env.APP_URL,
  );
  const response = await api(
    new Request(url, {
      method: event.requestContext.http.method,
      headers,
      ...(event.body
        ? {
            body: event.isBase64Encoded
              ? Buffer.from(event.body, 'base64')
              : event.body,
          }
        : {}),
    }),
  );
  const outputHeaders: Record<string, string> = {};
  response.headers.forEach((v, k) => {
    if (k !== 'set-cookie') outputHeaders[k] = v;
  });
  return {
    statusCode: response.status,
    headers: outputHeaders,
    cookies: response.headers.getSetCookie(),
    body: await response.text(),
  };
};
