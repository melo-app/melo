import { asNullableNumber } from './chat-value.util';

// 채팅 음식 사진 인식에서 쓰는 이미지 크기 읽기·좌표 정규화 순수 함수.
// Gemini가 돌려주는 음식 위치는 0~1, 0~100(%), 0~1000, 픽셀 좌표가 섞여 오므로
// 화면이 쓰는 0~1 범위(소수 셋째 자리)로 맞춘다.

export type FoodImagePosition = {
  x: number;
  y: number;
};

export type FoodImageDimensions = {
  width: number;
  height: number;
};

// 업로드된 이미지 바이트에서 크기를 읽는다. PNG·JPEG만 지원하고 나머지는 null.
export const getImageDimensions = (
  buffer: Buffer,
): FoodImageDimensions | null => {
  return getPngImageDimensions(buffer) ?? getJpegImageDimensions(buffer);
};

// PNG 서명(89 50 4E 47) 뒤 IHDR 청크의 16·20번째 바이트에 너비·높이가 있다.
const getPngImageDimensions = (buffer: Buffer): FoodImageDimensions | null => {
  if (
    buffer.length < 24 ||
    buffer[0] !== 0x89 ||
    buffer[1] !== 0x50 ||
    buffer[2] !== 0x4e ||
    buffer[3] !== 0x47
  ) {
    return null;
  }

  const width = buffer.readUInt32BE(16);
  const height = buffer.readUInt32BE(20);

  return width > 0 && height > 0 ? { width, height } : null;
};

// JPEG(FF D8)은 세그먼트를 따라가며 SOF 마커를 찾아 높이·너비를 읽는다.
const getJpegImageDimensions = (buffer: Buffer): FoodImageDimensions | null => {
  if (buffer.length < 4 || buffer[0] !== 0xff || buffer[1] !== 0xd8) {
    return null;
  }

  let offset = 2;

  while (offset < buffer.length) {
    if (buffer[offset] !== 0xff) {
      offset += 1;
      continue;
    }

    const marker = buffer[offset + 1];
    offset += 2;

    if (marker === 0xd9 || marker === 0xda) {
      break;
    }

    if (offset + 2 > buffer.length) {
      break;
    }

    const segmentLength = buffer.readUInt16BE(offset);

    if (segmentLength < 2 || offset + segmentLength > buffer.length) {
      break;
    }

    if (isJpegStartOfFrameMarker(marker)) {
      if (offset + 7 > buffer.length) {
        break;
      }

      const height = buffer.readUInt16BE(offset + 3);
      const width = buffer.readUInt16BE(offset + 5);

      return width > 0 && height > 0 ? { width, height } : null;
    }

    offset += segmentLength;
  }

  return null;
};

// SOF0~SOF15 중 DHT(C4)·JPG(C8)·DAC(CC)를 뺀 마커.
const isJpegStartOfFrameMarker = (marker: number): boolean => {
  return (
    (marker >= 0xc0 && marker <= 0xc3) ||
    (marker >= 0xc5 && marker <= 0xc7) ||
    (marker >= 0xc9 && marker <= 0xcb) ||
    (marker >= 0xcd && marker <= 0xcf)
  );
};

// 위치 객체를 0~1 좌표로 바꾼다. 중심 키(x/y → center_x/center_y → x_center/y_center)를
// 먼저 보고, 없으면 상자 모서리(x_min·left 등)의 중심을 쓴다. 읽을 수 없으면 null.
export const normalizeFoodImagePosition = (
  value: unknown,
  imageDimensions: FoodImageDimensions | null = null,
): FoodImagePosition | null => {
  if (!value || typeof value !== 'object') {
    return null;
  }

  const position = value as Record<string, unknown>;
  const x =
    asNullableNumber(position.x) ??
    asNullableNumber(position.center_x) ??
    asNullableNumber(position.x_center);
  const y =
    asNullableNumber(position.y) ??
    asNullableNumber(position.center_y) ??
    asNullableNumber(position.y_center);

  if (x !== null && y !== null) {
    return normalizeCoordinatePair(x, y, imageDimensions);
  }

  const xMin =
    asNullableNumber(position.x_min) ?? asNullableNumber(position.left);
  const yMin =
    asNullableNumber(position.y_min) ?? asNullableNumber(position.top);
  const xMax =
    asNullableNumber(position.x_max) ?? asNullableNumber(position.right);
  const yMax =
    asNullableNumber(position.y_max) ?? asNullableNumber(position.bottom);

  if (xMin === null || yMin === null || xMax === null || yMax === null) {
    return null;
  }

  return {
    ...normalizeCoordinatePair(
      (xMin + xMax) / 2,
      (yMin + yMax) / 2,
      imageDimensions,
    ),
  };
};

const clampNormalizedCoordinate = (value: number): number => {
  return roundNormalizedCoordinate(Math.min(Math.max(value, 0), 1));
};

// 좌표 단위 판정 순서: 100 초과~1000 이하는 1000분율 → 이미지 크기가 있고 100 초과면 픽셀
// → 나머지는 1 초과~100 이하를 %로 보고 0~1로 자른다.
export const normalizeCoordinatePair = (
  x: number,
  y: number,
  imageDimensions: FoodImageDimensions | null,
): FoodImagePosition => {
  const looksLikeThousandScaleCoordinate =
    (Math.abs(x) > 100 || Math.abs(y) > 100) &&
    Math.abs(x) <= 1000 &&
    Math.abs(y) <= 1000;

  if (looksLikeThousandScaleCoordinate) {
    return {
      x: clampNormalizedCoordinate(x / 1000),
      y: clampNormalizedCoordinate(y / 1000),
    };
  }

  const looksLikePixelCoordinate =
    !!imageDimensions && (Math.abs(x) > 100 || Math.abs(y) > 100);

  if (looksLikePixelCoordinate) {
    return {
      x: clampNormalizedCoordinate(x / imageDimensions.width),
      y: clampNormalizedCoordinate(y / imageDimensions.height),
    };
  }

  return {
    x: normalizeCoordinateUnit(x),
    y: normalizeCoordinateUnit(y),
  };
};

const normalizeCoordinateUnit = (value: number): number => {
  const normalizedValue =
    Math.abs(value) > 1 && Math.abs(value) <= 100 ? value / 100 : value;

  return clampNormalizedCoordinate(normalizedValue);
};

// 소수 셋째 자리 반올림. 좌표 외에 인식 신뢰도 반올림에도 쓴다.
export const roundNormalizedCoordinate = (value: number): number => {
  return Math.round(value * 1000) / 1000;
};
