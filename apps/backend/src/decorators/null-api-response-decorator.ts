import { applyDecorators } from '@nestjs/common';
import { ApiExtraModels, ApiResponse, getSchemaPath } from '@nestjs/swagger';
import { ResponseDto } from '../response-dto';
import { SUCCESS_RESPONSE_REQUIRED } from './success-response-required';

export interface NullApiResponseOption {
  status?: number;
  description?: string;
  message?: string;
}

export const NullApiResponse = (option: NullApiResponseOption) => {
  return applyDecorators(
    ApiExtraModels(ResponseDto),
    ApiResponse({
      status: option.status || 777,
      description: option.description || '설명 없음',
      schema: {
        allOf: [
          { $ref: getSchemaPath(ResponseDto) },
          {
            properties: {
              message: {
                type: 'string',
                example: option.message,
              },
              statusCode: {
                type: 'number',
                example: option.status,
              },
              // OpenAPI 3.0에는 null 타입이 없어 `nullable + enum: [null]`로 "항상 null"을 적는다.
              // 생성 타입(openapi-typescript)에서 `data: null`이 된다(nullable만 쓰면 unknown).
              data: {
                nullable: true,
                enum: [null],
                example: null,
              },
            },
            required: SUCCESS_RESPONSE_REQUIRED,
          },
        ],
      },
    }),
  );
};
