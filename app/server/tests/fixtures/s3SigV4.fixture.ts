// AWS Signature Version 4 for S3, written as a manifest's expression signing strategy (D312):
// connections are data, so an S3 bucket is reached by a manifest, not by code. The public
// fields name the access key, the region and the host the requests go to; the secret field is
// the secret access key. Checked against AWS's published example (tests/services/mediaSync).

export const S3_SIGV4 = [
  'cel.bind(t, rfc3339(now),',
  ' cel.bind(amz, t.substring(0, 4) + t.substring(5, 7) + t.substring(8, 10) + "T" + t.substring(11, 13) + t.substring(14, 16) + t.substring(17, 19) + "Z",',
  ' cel.bind(day, amz.substring(0, 8),',
  ' cel.bind(scope, day + "/" + public.region + "/s3/aws4_request",',
  ' cel.bind(canonical, request.method + "\\n" + request.path + "\\n" + canonical_query(request.query) + "\\n"',
  '   + "host:" + public.host + "\\n" + "x-amz-content-sha256:" + request.body_sha256 + "\\n" + "x-amz-date:" + amz + "\\n\\n"',
  '   + "host;x-amz-content-sha256;x-amz-date\\n" + request.body_sha256,',
  ' cel.bind(key, hmac_sha256(hmac_sha256(hmac_sha256(hmac_sha256("AWS4" + secret.secret_access_key, day), public.region), "s3"), "aws4_request"),',
  ' {"headers": {',
  '   "x-amz-date": amz, "x-amz-content-sha256": request.body_sha256,',
  '   "authorization": "AWS4-HMAC-SHA256 Credential=" + public.access_key_id + "/" + scope',
  '     + ", SignedHeaders=host;x-amz-content-sha256;x-amz-date, Signature="',
  '     + hex(hmac_sha256(key, "AWS4-HMAC-SHA256\\n" + amz + "\\n" + scope + "\\n" + hex(sha256(canonical))))',
  ' }}))))))',
].join('\n');
