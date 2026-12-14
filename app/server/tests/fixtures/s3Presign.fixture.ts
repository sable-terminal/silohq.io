// An S3 presigned read link (AWS Signature Version 4 in the query, UNSIGNED-PAYLOAD), written as a
// manifest's files.link expression (D326): the content request's URL, readable for request.seconds by
// whoever holds it, the secret never in it. The fields are the S3 signing expression's
// (s3SigV4.fixture.ts). Checked against SeaweedFS (tests/services/siloFilesStores.test.ts).

export const S3_PRESIGN = [
  'cel.bind(t, rfc3339(now),',
  ' cel.bind(amz, t.substring(0, 4) + t.substring(5, 7) + t.substring(8, 10) + "T" + t.substring(11, 13) + t.substring(14, 16) + t.substring(17, 19) + "Z",',
  ' cel.bind(day, amz.substring(0, 8),',
  ' cel.bind(scope, day + "/" + public.region + "/s3/aws4_request",',
  ' cel.bind(q, {"X-Amz-Algorithm": "AWS4-HMAC-SHA256", "X-Amz-Credential": public.access_key_id + "/" + scope, "X-Amz-Date": amz,',
  '   "X-Amz-Expires": string(request.seconds), "X-Amz-SignedHeaders": "host"},',
  ' cel.bind(canonical, "GET\\n" + request.path + "\\n" + canonical_query(q) + "\\nhost:" + public.host + "\\n\\nhost\\nUNSIGNED-PAYLOAD",',
  ' cel.bind(key, hmac_sha256(hmac_sha256(hmac_sha256(hmac_sha256("AWS4" + secret.secret_access_key, day), public.region), "s3"), "aws4_request"),',
  ' {"query": {',
  '   "X-Amz-Algorithm": "AWS4-HMAC-SHA256", "X-Amz-Credential": public.access_key_id + "/" + scope, "X-Amz-Date": amz,',
  '   "X-Amz-Expires": string(request.seconds), "X-Amz-SignedHeaders": "host",',
  '   "X-Amz-Signature": hex(hmac_sha256(key, "AWS4-HMAC-SHA256\\n" + amz + "\\n" + scope + "\\n" + hex(sha256(canonical))))',
  ' }})))))))',
].join('\n');
