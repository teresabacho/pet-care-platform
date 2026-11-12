import { registerAs } from '@nestjs/config';

export interface S3Config {
  endpoint: string;
  /**
   * Address the browser uses for presigned URLs. On the server the API talks to MinIO
   * inside Docker (http://minio:9000) while browsers go through Caddy (https://<host>);
   * the signature covers the host, so presigned URLs must be signed for the public one.
   */
  publicEndpoint: string;
  region: string;
  accessKey: string;
  secretKey: string;
  publicBucket: string;
  privateBucket: string;
  publicUrlBase: string;
  forcePathStyle: boolean;
  presignedUploadTtlSeconds: number;
  presignedDownloadTtlSeconds: number;
}

export default registerAs<S3Config>('s3', () => {
  const endpoint = process.env.S3_ENDPOINT ?? 'http://localhost:9000';
  return {
    endpoint,
    publicEndpoint: process.env.S3_PUBLIC_ENDPOINT || endpoint,
    region: process.env.S3_REGION ?? 'us-east-1',
    accessKey: process.env.S3_ACCESS_KEY ?? 'minioadmin',
    secretKey: process.env.S3_SECRET_KEY ?? 'minioadmin',
    publicBucket: process.env.S3_PUBLIC_BUCKET ?? 'pet-care-public',
    privateBucket: process.env.S3_PRIVATE_BUCKET ?? 'pet-care-private',
    publicUrlBase:
      process.env.S3_PUBLIC_URL_BASE ?? 'http://localhost:9000/pet-care-public',
    forcePathStyle: (process.env.S3_FORCE_PATH_STYLE ?? 'true') === 'true',
    presignedUploadTtlSeconds: Number(
      process.env.PRESIGNED_UPLOAD_TTL_SECONDS ?? 900,
    ),
    presignedDownloadTtlSeconds: Number(
      process.env.PRESIGNED_DOWNLOAD_TTL_SECONDS ?? 3600,
    ),
  };
});
