import sharp from 'sharp';

export async function validateAvatar(path: string, mimeType?: string): Promise<void> {
  const image = sharp(path, {failOn: 'warning', limitInputPixels: 16_000_000});
  const {format} = await image.metadata();
  if ((format !== 'jpeg' && format !== 'png')
    || (mimeType !== undefined && mimeType !== (format === 'jpeg' ? 'image/jpeg' : 'image/png'))) {
    throw new Error('Передайте корректное изображение JPG или PNG');
  }
  await image.stats();
}
