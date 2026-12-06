import { useMutation } from "@tanstack/react-query";

import { postRegisterUserInfo } from "@/features/sign-up/api/signUp.api";
import { isRequestAbortError } from "@/shared/api/requestCancellation";
import type { UseMutationCallback } from "@/shared/api/types/callback.types";
import { useSetTargets } from "@/shared/stores/targetNutrient.store";

export function useRegisterUserInfoMutation(callbacks?: UseMutationCallback) {
  const setTargets = useSetTargets();

  return useMutation({
    mutationFn: postRegisterUserInfo,
    onSuccess: (data) => {
      setTargets({
        target_calories: data.target_calories,
        // 서버는 [탄, 단, 지] 3개 배열을 주지만 생성 타입은 number[]다. 값은 그대로 넘긴다
        target_ratio: data.target_ratio as [carbs: number, protein: number, fat: number],
      });
      callbacks?.onSuccess?.();
    },
    onError: (error) => {
      if (isRequestAbortError(error)) return;
      callbacks?.onError?.(error);
    },
  });
}
