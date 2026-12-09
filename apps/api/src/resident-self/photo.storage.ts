import {
  DeleteObjectCommand,
  GetObjectCommand,
  ListObjectsV2Command,
  PutObjectCommand,
  S3Client,
} from '@aws-sdk/client-s3';
import { HttpException } from '@nestjs/common';
import { log } from '../observability/json-logger.js';

/** Private object storage for resident photographs. Bytes never go in PostgreSQL and nothing is served from a public URL. */
export interface PhotoStorage {
  /** `contentType` defaults to a JPEG photograph. Agreement documents pass application/pdf. */
  put(key: string, body: Buffer, contentType?: string): Promise<void>;
  get(key: string): Promise<Buffer | null>;
  delete(key: string): Promise<void>;
  /** Every object under a prefix, for the orphan sweep. Never used on a request path. */
  list(prefix: string): Promise<StoredObject[]>;
}

/** What a stored object is, from its key: agreement documents are PDFs, everything else in the bucket is a JPEG photograph. */
export const contentTypeForKey = (key: string) =>
  key.startsWith('agreements/') ? 'application/pdf' : 'image/jpeg';

export interface StoredObject {
  key: string;
  lastModified: Date;
}

export const PHOTO_STORAGE = Symbol('PHOTO_STORAGE');

/** A storage failure is a retryable 503, never a 500; the cause is logged without any key, URL or credential. */
export async function storageCall<T>(operation: () => Promise<T>): Promise<T> {
  try {
    return await operation();
  } catch (error) {
    log.error('resident photo storage failure', {
      context: 'resident-photo',
      errorName: (error as { name?: string }).name ?? 'Error',
    });
    throw new HttpException({ code: 'PHOTO_STORAGE_UNAVAILABLE' }, 503);
  }
}

/** S3-compatible (AWS S3, Cloudflare R2, Railway/Tigris buckets). The bucket must have public access blocked. */
export class S3PhotoStorage implements PhotoStorage {
  constructor(
    private readonly client: S3Client,
    private readonly bucket: string,
  ) {}

  async put(key: string, body: Buffer, contentType: string = 'image/jpeg') {
    await this.client.send(
      new PutObjectCommand({
        Bucket: this.bucket,
        Key: key,
        Body: body,
        ContentType: contentType,
        CacheControl: 'private, no-store',
      }),
    );
  }

  async get(key: string) {
    try {
      const out = await this.client.send(new GetObjectCommand({ Bucket: this.bucket, Key: key }));
      return out.Body ? Buffer.from(await out.Body.transformToByteArray()) : null;
    } catch (error) {
      if ((error as { name?: string }).name === 'NoSuchKey') return null;
      throw error;
    }
  }

  async delete(key: string) {
    await this.client.send(new DeleteObjectCommand({ Bucket: this.bucket, Key: key }));
  }

  async list(prefix: string) {
    const found: StoredObject[] = [];
    let token: string | undefined;
    do {
      const page = await this.client.send(
        new ListObjectsV2Command({ Bucket: this.bucket, Prefix: prefix, ContinuationToken: token }),
      );
      for (const item of page.Contents ?? [])
        if (item.Key) found.push({ key: item.Key, lastModified: item.LastModified ?? new Date() });
      token = page.IsTruncated ? page.NextContinuationToken : undefined;
    } while (token);
    return found;
  }
}

export class MemoryPhotoStorage implements PhotoStorage {
  readonly objects = new Map<string, Buffer>();
  readonly modified = new Map<string, Date>();
  readonly types = new Map<string, string>();
  async put(key: string, body: Buffer, contentType: string = 'image/jpeg') {
    this.objects.set(key, body);
    this.types.set(key, contentType);
    this.modified.set(key, new Date());
  }
  async list(prefix: string) {
    return [...this.objects.keys()]
      .filter((key) => key.startsWith(prefix))
      .map((key) => ({ key, lastModified: this.modified.get(key) ?? new Date() }));
  }
  async get(key: string) {
    return this.objects.get(key) ?? null;
  }
  async delete(key: string) {
    this.objects.delete(key);
  }
}

/** Absent configuration means the feature is off: no upload control is shown and the hostel policy behaves as OFF. */
export function photoStorageFromEnv(env: NodeJS.ProcessEnv = process.env): PhotoStorage | null {
  const bucket = env.PHOTO_STORAGE_BUCKET?.trim();
  const accessKeyId = env.PHOTO_STORAGE_ACCESS_KEY_ID?.trim();
  const secretAccessKey = env.PHOTO_STORAGE_SECRET_ACCESS_KEY?.trim();
  if (!bucket || !accessKeyId || !secretAccessKey) return null;
  const endpoint = env.PHOTO_STORAGE_ENDPOINT?.trim() || undefined;
  return new S3PhotoStorage(
    new S3Client({
      region: env.PHOTO_STORAGE_REGION?.trim() || 'auto',
      ...(endpoint ? { endpoint, forcePathStyle: true } : {}),
      credentials: { accessKeyId, secretAccessKey },
      // Cloudflare R2 rejects the extra checksum headers newer SDKs add by default; send them only when required.
      requestChecksumCalculation: 'WHEN_REQUIRED',
      responseChecksumValidation: 'WHEN_REQUIRED',
      // A hung provider must not hold a request open: fail fast, retry twice, then report storage unavailable.
      maxAttempts: 3,
      requestHandler: { connectionTimeout: 3_000, requestTimeout: 15_000 },
    }),
    bucket,
  );
}

/** Keys carry only opaque identifiers: no name, no phone, no original filename. */
export const photoKeys = (organizationId: string, residentId: string, token: string) => ({
  objectKey: `residents/${organizationId}/${residentId}/${token}.jpg`,
  thumbKey: `residents/${organizationId}/${residentId}/${token}-thumb.jpg`,
});
