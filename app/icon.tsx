import { ImageResponse } from 'next/og';

const SIZES = [192, 512];

export function generateImageMetadata() {
  return SIZES.map((s) => ({ id: String(s), size: { width: s, height: s }, contentType: 'image/png' }));
}

export default async function Icon({ id }: { id: Promise<string | number> }) {
  const size = Number(await id);
  return new ImageResponse(
    (
      <div
        style={{
          width: '100%',
          height: '100%',
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'center',
          background: '#0B0B0B',
          color: '#F2F2F2',
          fontSize: Math.round(size * 0.6),
          fontWeight: 700,
        }}
      >
        W
      </div>
    ),
    { width: size, height: size },
  );
}
