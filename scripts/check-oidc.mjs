// Inspect public identity metadata only. Never log the bearer token or JWT.
const endpoint = process.env.ACTIONS_ID_TOKEN_REQUEST_URL;
const bearer = process.env.ACTIONS_ID_TOKEN_REQUEST_TOKEN;
if (!endpoint || !bearer)
  throw new Error('GitHub OIDC is unavailable; the job needs id-token: write.');
const url = new URL(endpoint);
url.searchParams.set('audience', 'sts.amazonaws.com');
const response = await fetch(url, {
  headers: { Authorization: `Bearer ${bearer}` },
  signal: AbortSignal.timeout(15000),
});
if (!response.ok)
  throw new Error(`GitHub OIDC request failed: HTTP ${response.status}`);
const { value } = await response.json();
if (typeof value !== 'string' || value.split('.').length !== 3)
  throw new Error('Unexpected OIDC response.');
const claims = JSON.parse(
  Buffer.from(value.split('.')[1], 'base64url').toString('utf8'),
);
// Decoding here is diagnostic only; AWS STS verifies the token when assuming the role.
console.log(
  JSON.stringify(
    {
      role: process.env.AWS_DEPLOY_ROLE_ARN,
      iss: claims.iss,
      aud: claims.aud,
      sub: claims.sub,
      repository: claims.repository,
      repository_id: claims.repository_id,
      repository_owner_id: claims.repository_owner_id,
      environment: claims.environment,
      ref: claims.ref,
    },
    null,
    2,
  ),
);
console.log(
  'The AWS role trust policy must match this exact subject and audience.',
);
