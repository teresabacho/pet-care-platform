import { ConfigService } from '@nestjs/config';

import type { S3Config } from '../../config/s3.config';
import { StorageService } from './storage.service';

const baseCfg: S3Config = {
  endpoint: 'http://minio:9000',
  publicEndpoint: 'http://minio:9000',
  region: 'us-east-1',
  accessKey: 'test-access',
  secretKey: 'test-secret',
  publicBucket: 'pet-care-public',
  privateBucket: 'pet-care-private',
  publicUrlBase: 'https://example.test/pet-care-public',
  forcePathStyle: true,
  presignedUploadTtlSeconds: 900,
  presignedDownloadTtlSeconds: 3600,
};

function makeService(cfg: S3Config): StorageService {
  const config = { get: () => cfg } as unknown as ConfigService;
  return new StorageService(config);
}

describe('StorageService presigned URLs', () => {
  it('signs for the internal endpoint when no public one is set', async () => {
    const service = makeService(baseCfg);
    const url = new URL(
      await service.getPresignedUploadUrl('PUBLIC', 'a/b.jpg', 'image/jpeg'),
    );
    expect(url.origin).toBe('http://minio:9000');
    expect(url.pathname).toBe('/pet-care-public/a/b.jpg');
    service.onModuleDestroy();
  });

  it('signs upload and download URLs for the public endpoint', async () => {
    const service = makeService({
      ...baseCfg,
      publicEndpoint: 'https://example.test',
    });
    const upload = new URL(
      await service.getPresignedUploadUrl('PUBLIC', 'a/b.jpg', 'image/jpeg'),
    );
    const download = new URL(
      await service.getPresignedDownloadUrl('PRIVATE', 'c/d.mp4'),
    );

    expect(upload.origin).toBe('https://example.test');
    expect(upload.pathname).toBe('/pet-care-public/a/b.jpg');
    expect(upload.searchParams.get('X-Amz-SignedHeaders')).toContain('host');
    expect(download.origin).toBe('https://example.test');
    expect(download.pathname).toBe('/pet-care-private/c/d.mp4');
    service.onModuleDestroy();
  });
});
