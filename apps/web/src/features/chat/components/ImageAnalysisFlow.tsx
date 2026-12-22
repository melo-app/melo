import { useActivity } from "@stackflow/react";
import { QueryClient, useQueryClient } from "@tanstack/react-query";
import { useEffect, useRef, useState } from "react";

import { MODE } from "@/features/camera/constants/camera.constant";
import {
  getCapturedImagePreviewSrc,
  getRecognitionErrorFeedback,
  getRecordFailureReason,
  getScanKind,
} from "@/features/camera/utils/cameraCapture";
import { getChatHistory } from "@/features/chat/api/chat.api";
import { AssistantPendingMessage } from "@/features/chat/components/AssistantPendingMessage";
import { useImageAnalysisMutation } from "@/features/chat/hooks/mutations/useImageAnalysis.mutation";
import { useRegisterChatMealMutation } from "@/features/chat/hooks/mutations/useRegisterMeal.mutation";
import { queryKeys } from "@/features/chat/hooks/queries/queryKey";
import { MealTimeSelectCard } from "@/features/chat/pages/AIChatPage";
import { useClearImage, useGetImage } from "@/features/chat/stores/camera.store";
import styles from "@/features/chat/styles/AIChatPage.module.css";
import { getCurrentDateTime } from "@/features/chat/utils/date.util";
import { trackScanFail, trackScanSuccess } from "@/shared/analytics/scanEvents";
import { isRequestAbortError } from "@/shared/api/requestCancellation";
import { captureScreenRequestScope, type ScreenRequestScope } from "@/shared/api/screenRequests";
import type { MealType } from "@/shared/api/types/api.dto";
import { toast } from "@/shared/commons/toast/toast";

interface MealTimeDecision {
  status: "waiting" | "confirmed" | "skipped";
  mealTime?: MealType;
}

// screen: CHA-01-001
export function ImageAnalysisFlow({
  enabled,
  waitForResponse,
  onAnalysisStart,
}: {
  enabled?: boolean;
  waitForResponse: (chatId: number) => Promise<void>;
  onAnalysisStart: () => void;
}) {
  const { id: screenId, isActive } = useActivity();
  const queryClient = useQueryClient();
  const getImage = useGetImage();
  const clearImage = useClearImage();

  const [decision, setDecision] = useState<MealTimeDecision>({
    status: "waiting",
  });
  const [{ dateKey, mealTime: initMealTime }] = useState(getCurrentDateTime);
  // 저장에 실패해 시간대 카드를 다시 띄운 횟수
  const [retryCount, setRetryCount] = useState(0);
  const flowEndRef = useRef<HTMLDivElement>(null);
  const [historyStatus, setHistoryStatus] = useState<"pending" | "success">("pending");

  const hasStartedRef = useRef(false);
  const historyRequestedRef = useRef(false);
  // 분석 답변을 대화에 이미 보여 줬으면, 저장을 다시 시도할 때 답변을 또 기다리지 않는다
  const isResponseShownRef = useRef(false);

  const previewSrc = getImage ? getCapturedImagePreviewSrc(getImage.image) : null;
  const mode = getImage?.image.mode;
  const isMealTimeCardVisible = mode === MODE.FOOD && decision.status === "waiting";

  const {
    mutate: analyzeImage,
    data: analysisResult,
    isPending: analyzePending,
    isSuccess: analysisSuccess,
  } = useImageAnalysisMutation({
    onSuccess: (result) => {
      const kind = getScanKind(mode);

      trackScanSuccess(
        kind,
        "chat",
        kind === "food"
          ? (result.feedback?.menus ?? []).map((menu) => ({
              menu_id: menu.menu_id,
              menu_name: menu.menu_name,
            }))
          : undefined,
      );
    },
    onError: (error) => {
      // 분석 실패
      if (isRequestAbortError(error)) {
        if (getImage) {
          clearImage(getImage.id);
        }
        return;
      }

      trackScanFail(getScanKind(mode), { source: "chat", reason: getRecordFailureReason(error) });

      // 사진 기록 화면의 실패 모달과 같은 원인별 문구를 채팅 하단 토스트로 보여 준다
      const feedback = getRecognitionErrorFeedback(error, getImage?.source ?? "camera");

      toast.show({
        type: "error",
        title: feedback.title,
        description: feedback.description,
        timeout: 0,
        dismissible: true,
        position: "bottom",
      });

      if (getImage) {
        clearImage(getImage.id);
      }
    },
  });
  const { mutateAsync: registerChatMeal, isPending: isSavingMeal } = useRegisterChatMealMutation();

  useEffect(() => {
    if (!getImage) return;
    if (!isActive) {
      if (hasStartedRef.current) clearImage(getImage.id);
      return;
    }
    if (!enabled || hasStartedRef.current) return;

    const screen = captureScreenRequestScope(screenId);
    if (!screen.isActive()) return;

    hasStartedRef.current = true;

    onAnalysisStart();
    analyzeImage({ image: getImage.image, screen });
  }, [enabled, isActive, screenId, getImage, clearImage, analyzeImage, onAnalysisStart]);

  useEffect(() => {
    if (!isActive || !getImage) return;
    if (!analysisSuccess || !analysisResult) return;
    if (historyRequestedRef.current) return;

    // 음식 사진은 사용자의 결정까지 기다립니다.
    if (mode === MODE.FOOD && decision.status === "waiting") return;

    const shouldSaveMeal = mode === MODE.FOOD && decision.status === "confirmed";

    const selectedMealTime = decision.mealTime;

    if (shouldSaveMeal && selectedMealTime === undefined) return;

    const screen = captureScreenRequestScope(screenId);
    if (!screen.isActive()) return;

    const captureId = getImage.id;
    const result = analysisResult;

    // 리렌더링으로 같은 작업이 다시 시작되는 것을 막습니다.
    historyRequestedRef.current = true;

    async function finishImageAnalysis() {
      let step: "history" | "meal" = "history";

      try {
        if (!isResponseShownRef.current) {
          const history = await refreshChatHistory(queryClient, screen);
          screen.assertActive();

          if (shouldSaveMeal) {
            const responseChatId = history.chat_list[0]?.id;
            if (responseChatId === undefined) {
              throw new Error("표시할 응답을 찾지 못했어요.");
            }
            setHistoryStatus("success");
            await screen.run(() => waitForResponse(responseChatId));
            screen.assertActive();
          } else {
            setHistoryStatus("success");
          }
          isResponseShownRef.current = true;
        }

        if (shouldSaveMeal && selectedMealTime !== undefined) {
          step = "meal";

          await registerChatMeal({
            dateKey,
            mealTime: selectedMealTime,
            menus: (result.feedback?.menus ?? []).map((menu) => ({
              id: menu.menu_id,
              name: menu.menu_name,
              quantity: menu.estimated_quantity ?? menu.weight,
              mode: menu.estimated_quantity != null ? "weight" : "unit",
            })),
            image: result.image_url ?? undefined,
            screen,
          });
          screen.assertActive();
        }

        // 기록 취소와 영양성분표 분석은 저장 없이 여기까지 옵니다.
        clearImage(captureId);
      } catch (error) {
        if (isRequestAbortError(error) || !screen.isActive()) return;

        const hasMenus = (result.feedback?.menus ?? []).length > 0;

        // 사진 상태가 남아 있으면 입력창이 계속 막힌다. 저장할 음식이 없으면 알리고 바로 끝낸다
        if (!shouldSaveMeal || !hasMenus) {
          if (step === "history") {
            toast.error("분석 결과를 대화에 불러오지 못했어요", "잠시 후 다시 확인해주세요");
          } else {
            toast.error("사진에서 음식을 찾지 못했어요", "음식이 잘 보이게 다시 촬영해주세요");
          }
          clearImage(captureId);
          return;
        }

        toast.error(
          step === "history"
            ? "분석 결과를 불러오지 못했어요. 다시 시도해주세요."
            : "식사 기록을 저장하지 못했어요. 다시 시도해주세요.",
        );

        // 시간대 카드로 돌아가 다시 고르거나 그만둘 수 있게 한다
        historyRequestedRef.current = false;
        setHistoryStatus((status) => (status === "success" ? status : "pending"));
        setDecision({ status: "waiting" });
        setRetryCount((count) => count + 1);
      }
    }

    void finishImageAnalysis();
  }, [
    isActive,
    getImage,
    analysisSuccess,
    analysisResult,
    mode,
    decision,
    screenId,
    queryClient,
    dateKey,
    registerChatMeal,
    clearImage,
    waitForResponse,
  ]);

  // 다시 띄운 카드가 입력창 아래로 가려지지 않게 한다
  useEffect(() => {
    if (retryCount > 0) flowEndRef.current?.scrollIntoView({ block: "end" });
  }, [retryCount]);

  const isHistoryLoading = analysisSuccess && historyStatus === "pending";

  const showPending =
    !isMealTimeCardVisible && (analyzePending || isHistoryLoading || isSavingMeal);

  return (
    <div className={styles.conversation}>
      {previewSrc && historyStatus !== "success" && (
        <div className={styles.messageArea} data-owner="user">
          <img src={previewSrc} className={styles.sendImage} alt="촬영한 음식 또는 영양성분표" />
        </div>
      )}

      <div className={styles.messageArea} data-owner="ai">
        {isMealTimeCardVisible && (
          <MealTimeSelectCard
            initMealTime={initMealTime}
            onConfirm={(mealTime) => {
              setDecision({ status: "confirmed", mealTime });
            }}
            onDismiss={() => {
              setDecision({ status: "skipped" });
            }}
          />
        )}

        {showPending && <AssistantPendingMessage />}
      </div>
      <div ref={flowEndRef} />
    </div>
  );
}

async function refreshChatHistory(queryClient: QueryClient, screen: ScreenRequestScope) {
  screen.assertActive();

  await queryClient.cancelQueries({
    queryKey: queryKeys.chatHistory,
    exact: true,
  });

  return screen.run(() =>
    queryClient.fetchQuery({
      queryKey: queryKeys.chatHistory,
      queryFn: getChatHistory,
      staleTime: 0,
      retry: false,
    }),
  );
}
