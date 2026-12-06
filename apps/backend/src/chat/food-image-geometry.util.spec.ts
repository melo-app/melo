import { ChatService } from './chat.service';

// 1차: 옮기기 전 ChatService 메서드로 기대값을 고정한다(이동 후 같은 기대값으로 새 함수를 검사).
const legacy = Object.create(ChatService.prototype) as any;
const getImageDimensions = (buffer: Buffer) =>
  legacy.getImageDimensions(buffer);
const normalizeFoodImagePosition = (value: unknown, dims: any = null) =>
  legacy.normalizeFoodImagePosition(value, dims);
const normalizeCoordinatePair = (x: number, y: number, dims: any) =>
  legacy.normalizeCoordinatePair(x, y, dims);
const roundNormalizedCoordinate = (value: number) =>
  legacy.roundNormalizedCoordinate(value);
const asNullableNumber = (value: unknown) => legacy.asNullableNumber(value);

const pngHeader = (width: number, height: number): Buffer => {
  const buffer = Buffer.alloc(24);
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).copy(buffer);
  buffer.writeUInt32BE(13, 8);
  buffer.write('IHDR', 12, 'ascii');
  buffer.writeUInt32BE(width, 16);
  buffer.writeUInt32BE(height, 20);
  return buffer;
};

// SOI → APP0(길이 16) → SOF 마커(길이 17: 정밀도 1 + 높이 2 + 너비 2 + ...)
const jpegHeader = (
  width: number,
  height: number,
  sofMarker = 0xc0,
): Buffer => {
  const app0 = Buffer.alloc(2 + 16);
  app0[0] = 0xff;
  app0[1] = 0xe0;
  app0.writeUInt16BE(16, 2);
  const sof = Buffer.alloc(2 + 17);
  sof[0] = 0xff;
  sof[1] = sofMarker;
  sof.writeUInt16BE(17, 2);
  sof[4] = 8;
  sof.writeUInt16BE(height, 5);
  sof.writeUInt16BE(width, 7);
  return Buffer.concat([Buffer.from([0xff, 0xd8]), app0, sof]);
};

describe('food image geometry', () => {
  describe('getImageDimensions', () => {
    it('reads PNG IHDR width and height', () => {
      expect(getImageDimensions(pngHeader(640, 480))).toEqual({
        width: 640,
        height: 480,
      });
    });

    it('reads JPEG SOF width and height after skipping other segments', () => {
      expect(getImageDimensions(jpegHeader(1024, 768))).toEqual({
        width: 1024,
        height: 768,
      });
      expect(getImageDimensions(jpegHeader(300, 200, 0xc2))).toEqual({
        width: 300,
        height: 200,
      });
    });

    it('returns null for zero sizes, non-SOF markers, truncated and unknown data', () => {
      expect(getImageDimensions(pngHeader(0, 480))).toBeNull();
      expect(getImageDimensions(jpegHeader(0, 768))).toBeNull();
      // 0xc4(DHT)는 SOF가 아니므로 건너뛰고 끝까지 가서 null
      expect(getImageDimensions(jpegHeader(300, 200, 0xc4))).toBeNull();
      expect(getImageDimensions(pngHeader(640, 480).subarray(0, 20))).toBeNull();
      expect(getImageDimensions(Buffer.from([0xff, 0xd8, 0xff, 0xd9]))).toBeNull();
      expect(getImageDimensions(Buffer.from('GIF89a'))).toBeNull();
      expect(getImageDimensions(Buffer.alloc(0))).toBeNull();
    });
  });

  describe('normalizeCoordinatePair', () => {
    it('keeps 0~1 values and rounds to three decimals', () => {
      expect(normalizeCoordinatePair(0.12345, 0.9876, null)).toEqual({
        x: 0.123,
        y: 0.988,
      });
    });

    it('treats 1~100 as percent', () => {
      expect(normalizeCoordinatePair(50, 25, null)).toEqual({
        x: 0.5,
        y: 0.25,
      });
    });

    it('treats values over 100 up to 1000 as thousand scale before pixel scale', () => {
      expect(
        normalizeCoordinatePair(500, 250, { width: 2000, height: 1000 }),
      ).toEqual({ x: 0.5, y: 0.25 });
    });

    it('uses image size for pixel coordinates over 1000', () => {
      expect(
        normalizeCoordinatePair(1500, 600, { width: 3000, height: 1200 }),
      ).toEqual({ x: 0.5, y: 0.5 });
    });

    it('clamps out of range values without image size', () => {
      expect(normalizeCoordinatePair(1500, -3, null)).toEqual({
        x: 1,
        y: 0,
      });
    });
  });

  describe('normalizeFoodImagePosition', () => {
    it('reads center keys in priority order', () => {
      expect(normalizeFoodImagePosition({ x: 0.2, y: 0.4 })).toEqual({
        x: 0.2,
        y: 0.4,
      });
      expect(
        normalizeFoodImagePosition({ center_x: '30', center_y: '60' }),
      ).toEqual({ x: 0.3, y: 0.6 });
      expect(
        normalizeFoodImagePosition({ x_center: 0.1, y_center: 0.9 }),
      ).toEqual({ x: 0.1, y: 0.9 });
    });

    it('uses box center when only box edges exist', () => {
      expect(
        normalizeFoodImagePosition({
          x_min: 100,
          y_min: 200,
          x_max: 300,
          y_max: 400,
        }),
      ).toEqual({ x: 0.2, y: 0.3 });
      expect(
        normalizeFoodImagePosition({ left: 0, top: 0, right: 0.5, bottom: 1 }),
      ).toEqual({ x: 0.25, y: 0.5 });
    });

    it('returns null for missing or non-object input', () => {
      expect(normalizeFoodImagePosition(null)).toBeNull();
      expect(normalizeFoodImagePosition('0.5,0.5')).toBeNull();
      expect(normalizeFoodImagePosition({ x: 0.5 })).toBeNull();
      expect(
        normalizeFoodImagePosition({ x_min: 1, y_min: 1, x_max: 2 }),
      ).toBeNull();
    });
  });

  it('roundNormalizedCoordinate rounds to three decimals', () => {
    expect(roundNormalizedCoordinate(0.12345)).toBe(0.123);
    expect(roundNormalizedCoordinate(0.9995)).toBe(1);
  });

  it('asNullableNumber parses numbers and numeric strings', () => {
    expect(asNullableNumber(12.5)).toBe(12.5);
    expect(asNullableNumber('1,234.5 kcal')).toBe(1234.5);
    expect(asNullableNumber('-3g')).toBe(-3);
    expect(asNullableNumber('')).toBeNull();
    expect(asNullableNumber(null)).toBeNull();
    expect(asNullableNumber(undefined)).toBeNull();
    expect(asNullableNumber('없음')).toBeNull();
    expect(asNullableNumber(Number.NaN)).toBeNull();
    expect(asNullableNumber({})).toBeNull();
  });
});
