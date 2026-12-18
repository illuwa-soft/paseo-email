import type { PluginHostProps } from "@getpaseo/plugin/client";
import { Icon } from "@getpaseo/plugin/client/ui";
import { memo, useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  Animated,
  PanResponder,
  type PanResponderGestureState,
  Pressable,
  StyleSheet,
  Text,
  View,
} from "react-native";
import type { MessageSummary } from "../shared/contracts";
import { formatShortDate } from "../shared/format";
import { useEmailTranslation } from "./i18n";

export type CheckboxState = "unchecked" | "checked" | "indeterminate";

const SWIPE_ACTIONS_WIDTH = 132;
const SWIPE_STAR_WIDTH = 64;
const SWIPE_DELETE_WIDTH = 68;
const SWIPE_START_THRESHOLD = 10;
const SWIPE_DIRECTION_RATIO = 1.5;
const SWIPE_VELOCITY_THRESHOLD = 0.35;
const EMPTY_PAN_HANDLERS = {};

export function useRowHover(onLeave?: () => void, disabled = false) {
  const [hovered, setHovered] = useState(false);
  const pointerInsideRef = useRef(false);
  const leaveTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const onLeaveRef = useRef(onLeave);
  onLeaveRef.current = onLeave;
  const disabledRef = useRef(disabled);
  disabledRef.current = disabled;

  const clearLeaveTimer = useCallback(() => {
    if (leaveTimerRef.current !== null) {
      clearTimeout(leaveTimerRef.current);
      leaveTimerRef.current = null;
    }
  }, []);

  useEffect(() => clearLeaveTimer, [clearLeaveTimer]);

  useEffect(() => {
    if (disabled) {
      pointerInsideRef.current = false;
      clearLeaveTimer();
      setHovered(false);
    }
  }, [disabled, clearLeaveTimer]);

  const handlePointerEnter = useCallback(() => {
    if (disabledRef.current) return;
    pointerInsideRef.current = true;
    clearLeaveTimer();
    setHovered(true);
  }, [clearLeaveTimer]);

  const handlePointerLeave = useCallback(() => {
    if (disabledRef.current) return;
    pointerInsideRef.current = false;
    clearLeaveTimer();
    setHovered(false);
    onLeaveRef.current?.();
  }, [clearLeaveTimer]);

  const handleChildHoverIn = useCallback(() => {
    if (disabledRef.current) return;
    clearLeaveTimer();
    setHovered(true);
  }, [clearLeaveTimer]);

  const handleChildHoverOut = useCallback(() => {
    if (disabledRef.current) return;
    if (pointerInsideRef.current) return;
    clearLeaveTimer();
    leaveTimerRef.current = setTimeout(() => {
      leaveTimerRef.current = null;
      if (!pointerInsideRef.current && !disabledRef.current) {
        setHovered(false);
        onLeaveRef.current?.();
      }
    }, 60);
  }, [clearLeaveTimer]);

  return {
    hovered: disabled ? false : hovered,
    handlePointerEnter,
    handlePointerLeave,
    handleChildHoverIn,
    handleChildHoverOut,
  };
}

interface UseSwipeRowOptions {
  itemKey: string;
  enabled: boolean;
  open: boolean;
  disabled: boolean;
  actionsWidth?: number;
  onOpenChange?: (key: string, open: boolean) => void;
  onClose?: () => void;
}

function useSwipeRow({
  itemKey,
  enabled,
  open,
  disabled,
  actionsWidth = SWIPE_ACTIONS_WIDTH,
  onOpenChange,
  onClose,
}: UseSwipeRowOptions) {
  const translateX = useRef(new Animated.Value(0)).current;
  const actionsOpacity = useMemo(
    () =>
      translateX.interpolate({
        inputRange: [-8, -1, 0],
        outputRange: [1, 0.3, 0],
        extrapolate: "clamp",
      }),
    [translateX],
  );

  const currentOffsetRef = useRef(0);
  const targetOffsetRef = useRef(0);
  const dragStartOffsetRef = useRef(0);
  const draggingRef = useRef(false);
  const justDraggedRef = useRef(false);
  const justDraggedTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const activeAnimRef = useRef<Animated.CompositeAnimation | null>(null);
  const prevItemKeyRef = useRef(itemKey);

  const itemKeyRef = useRef(itemKey);
  itemKeyRef.current = itemKey;
  const enabledRef = useRef(enabled);
  enabledRef.current = enabled;
  const openRef = useRef(open);
  openRef.current = open;
  const disabledRef = useRef(disabled);
  disabledRef.current = disabled;
  const actionsWidthRef = useRef(actionsWidth);
  actionsWidthRef.current = actionsWidth;
  const onOpenChangeRef = useRef(onOpenChange);
  onOpenChangeRef.current = onOpenChange;
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;

  useEffect(() => {
    const listenerId = translateX.addListener(({ value }) => {
      currentOffsetRef.current = value;
    });
    return () => {
      translateX.removeListener(listenerId);
      activeAnimRef.current?.stop();
      activeAnimRef.current = null;
      if (justDraggedTimerRef.current !== null) {
        clearTimeout(justDraggedTimerRef.current);
        justDraggedTimerRef.current = null;
      }
    };
  }, [translateX]);

  const animateTo = useCallback(
    (target: number) => {
      activeAnimRef.current?.stop();
      targetOffsetRef.current = target;
      const width = actionsWidthRef.current;
      const distance = Math.abs(currentOffsetRef.current - target);
      if (distance < 0.5) {
        translateX.setValue(target);
        currentOffsetRef.current = target;
        activeAnimRef.current = null;
        return;
      }
      const duration = Math.max(100, Math.min(200, Math.round((distance / width) * 180)));
      const anim = Animated.timing(translateX, {
        toValue: target,
        duration,
        useNativeDriver: false,
      });
      activeAnimRef.current = anim;
      anim.start(({ finished }) => {
        if (activeAnimRef.current === anim) {
          activeAnimRef.current = null;
        }
        if (finished) {
          currentOffsetRef.current = target;
        }
      });
    },
    [translateX],
  );

  const scheduleClearJustDragged = useCallback(() => {
    if (justDraggedTimerRef.current !== null) {
      clearTimeout(justDraggedTimerRef.current);
    }
    justDraggedTimerRef.current = setTimeout(() => {
      justDraggedTimerRef.current = null;
      justDraggedRef.current = false;
    }, 120);
  }, []);

  const closeSwipe = useCallback(() => {
    animateTo(0);
    onCloseRef.current?.();
    onOpenChangeRef.current?.(itemKeyRef.current, false);
  }, [animateTo]);

  const consumeJustDragged = useCallback((): boolean => {
    if (!justDraggedRef.current) return false;
    justDraggedRef.current = false;
    if (justDraggedTimerRef.current !== null) {
      clearTimeout(justDraggedTimerRef.current);
      justDraggedTimerRef.current = null;
    }
    return true;
  }, []);

  const isSwipeOpenOrOffset = useCallback((): boolean => {
    return openRef.current || currentOffsetRef.current < -1;
  }, []);

  const panResponder = useRef(
    PanResponder.create({
      onStartShouldSetPanResponder: () => false,
      onStartShouldSetPanResponderCapture: () => false,
      onMoveShouldSetPanResponder: (_evt, gs) => shouldClaimPan(gs),
      onMoveShouldSetPanResponderCapture: (_evt, gs) => shouldClaimPan(gs),
      onPanResponderTerminationRequest: () => false,
      onPanResponderGrant: () => {
        activeAnimRef.current?.stop();
        activeAnimRef.current = null;
        draggingRef.current = true;
        justDraggedRef.current = true;
        if (justDraggedTimerRef.current !== null) {
          clearTimeout(justDraggedTimerRef.current);
          justDraggedTimerRef.current = null;
        }
        dragStartOffsetRef.current = currentOffsetRef.current;
      },
      onPanResponderMove: (_evt, gs) => {
        const width = actionsWidthRef.current;
        const next = Math.max(-width, Math.min(0, dragStartOffsetRef.current + gs.dx));
        currentOffsetRef.current = next;
        translateX.setValue(next);
      },
      onPanResponderRelease: (_evt, gs) => {
        settleGesture(gs);
      },
      onPanResponderTerminate: (_evt, gs) => {
        settleGesture(gs);
      },
    }),
  ).current;

  function shouldClaimPan(gs: PanResponderGestureState): boolean {
    if (!enabledRef.current) return false;
    const isCurrentlyOpen = openRef.current || currentOffsetRef.current < -1;
    if (disabledRef.current && !isCurrentlyOpen) return false;
    const absDx = Math.abs(gs.dx);
    const absDy = Math.abs(gs.dy);
    if (absDx <= SWIPE_START_THRESHOLD || absDx <= absDy * SWIPE_DIRECTION_RATIO) {
      return false;
    }
    if (!isCurrentlyOpen && gs.dx >= -SWIPE_START_THRESHOLD) {
      return false;
    }
    return true;
  }

  function settleGesture(gs: PanResponderGestureState): void {
    draggingRef.current = false;
    scheduleClearJustDragged();
    const width = actionsWidthRef.current;
    const finalOffset = Math.max(-width, Math.min(0, dragStartOffsetRef.current + gs.dx));
    let shouldOpen: boolean;
    if (disabledRef.current) {
      shouldOpen = false;
    } else if (gs.vx < -SWIPE_VELOCITY_THRESHOLD) {
      shouldOpen = true;
    } else if (gs.vx > SWIPE_VELOCITY_THRESHOLD) {
      shouldOpen = false;
    } else {
      shouldOpen = finalOffset <= -(width / 2);
    }
    const target = shouldOpen ? -width : 0;
    animateTo(target);
    onOpenChangeRef.current?.(itemKeyRef.current, shouldOpen);
    if (!shouldOpen) {
      onCloseRef.current?.();
    }
  }

  useEffect(() => {
    if (prevItemKeyRef.current !== itemKey) {
      prevItemKeyRef.current = itemKey;
      activeAnimRef.current?.stop();
      activeAnimRef.current = null;
      draggingRef.current = false;
      const target = enabled && open ? -actionsWidth : 0;
      targetOffsetRef.current = target;
      currentOffsetRef.current = target;
      translateX.setValue(target);
      return;
    }

    if (!enabled) {
      activeAnimRef.current?.stop();
      activeAnimRef.current = null;
      draggingRef.current = false;
      targetOffsetRef.current = 0;
      currentOffsetRef.current = 0;
      translateX.setValue(0);
      return;
    }

    if (draggingRef.current) return;

    const target = open ? -actionsWidth : 0;
    if (activeAnimRef.current && targetOffsetRef.current === target) {
      return;
    }
    if (Math.abs(currentOffsetRef.current - target) < 0.5) {
      targetOffsetRef.current = target;
      return;
    }
    animateTo(target);
  }, [itemKey, enabled, open, actionsWidth, animateTo, translateX]);

  useEffect(() => {
    if (enabled && open && disabled) {
      closeSwipe();
    }
  }, [enabled, open, disabled, closeSwipe]);

  return {
    translateX,
    actionsOpacity,
    panHandlers: enabled ? panResponder.panHandlers : EMPTY_PAN_HANDLERS,
    closeSwipe,
    consumeJustDragged,
    isSwipeOpenOrOffset,
  };
}

export interface SelectionCheckboxProps {
  state: CheckboxState;
  accessibilityLabel: string;
  parentHovered?: boolean;
  disabled?: boolean;
  theme: PluginHostProps["theme"];
  onHoverIn?: () => void;
  onHoverOut?: () => void;
  onPress: () => void;
}

export const SelectionCheckbox = memo(function SelectionCheckbox({
  state,
  accessibilityLabel,
  parentHovered = false,
  disabled = false,
  theme,
  onHoverIn,
  onHoverOut,
  onPress,
}: SelectionCheckboxProps) {
  const [hovered, setHovered] = useState(false);
  const active = state !== "unchecked";

  return (
    <Pressable
      accessibilityRole="checkbox"
      accessibilityLabel={accessibilityLabel}
      accessibilityState={{
        checked: state === "indeterminate" ? "mixed" : state === "checked",
        disabled,
      }}
      disabled={disabled}
      hitSlop={6}
      onHoverIn={() => {
        setHovered(true);
        onHoverIn?.();
      }}
      onHoverOut={() => {
        setHovered(false);
        onHoverOut?.();
      }}
      onPress={(e) => {
        e.stopPropagation?.();
        onPress();
      }}
      style={({ pressed }) => [
        styles.checkboxBox,
        {
          backgroundColor: active
            ? theme.colors.accent
            : pressed || hovered
              ? theme.colors.surface2
              : theme.colors.surface0,
          borderColor: active
            ? theme.colors.accent
            : hovered || parentHovered
              ? theme.colors.foregroundMuted
              : theme.colors.border,
          opacity: disabled ? 0.45 : 1,
        },
      ]}
    >
      {state === "checked" && (
        <Icon name="Check" size={11} color={theme.colors.accentForeground} />
      )}
      {state === "indeterminate" && (
        <Icon name="Minus" size={11} color={theme.colors.accentForeground} />
      )}
    </Pressable>
  );
});

interface HoverRowActionsProps {
  item: MessageSummary;
  rowBg: string;
  confirmPermanentDelete: boolean;
  onRequestConfirmPermanentDelete: () => void;
  onResetConfirmPermanentDelete: () => void;
  onChildHoverIn: () => void;
  onChildHoverOut: () => void;
  actionsDisabled?: boolean;
  deleteDisabled?: boolean;
  theme: PluginHostProps["theme"];
  onToggleStar: (item: MessageSummary) => void;
  onDelete: (item: MessageSummary) => void;
}

function HoverRowActions({
  item,
  rowBg,
  confirmPermanentDelete,
  onRequestConfirmPermanentDelete,
  onResetConfirmPermanentDelete,
  onChildHoverIn,
  onChildHoverOut,
  actionsDisabled = false,
  deleteDisabled = false,
  theme,
  onToggleStar,
  onDelete,
}: HoverRowActionsProps) {
  const { t } = useEmailTranslation();
  const [starHovered, setStarHovered] = useState(false);
  const [deleteHovered, setDeleteHovered] = useState(false);

  const isPermanentDelete =
    item.folder === "trash" || item.folder === "spam" || item.folder === "drafts";
  const isDeleteDisabled = actionsDisabled || deleteDisabled;

  return (
    <View style={[styles.hoverActionsPill, { backgroundColor: rowBg }]}>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={item.starred ? t("mail.unstar") : t("mail.star")}
        disabled={actionsDisabled}
        hitSlop={4}
        onHoverIn={() => {
          setStarHovered(true);
          onChildHoverIn();
        }}
        onHoverOut={() => {
          setStarHovered(false);
          onChildHoverOut();
        }}
        onPress={(e) => {
          e.stopPropagation?.();
          onToggleStar(item);
        }}
        style={({ pressed }) => [
          styles.hoverIconBtn,
          {
            backgroundColor:
              pressed || starHovered ? theme.colors.surface2 : theme.colors.surface0,
            borderColor: starHovered ? theme.colors.foregroundMuted : theme.colors.border,
            opacity: actionsDisabled ? 0.45 : 1,
          },
        ]}
      >
        <Icon
          name="Star"
          size={13}
          color={item.starred || starHovered ? "#D97706" : theme.colors.foregroundMuted}
        />
      </Pressable>

      {isPermanentDelete && confirmPermanentDelete ? (
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={t("mail.confirmDeleteForever")}
          disabled={isDeleteDisabled}
          hitSlop={4}
          onHoverIn={onChildHoverIn}
          onHoverOut={onChildHoverOut}
          onPress={(e) => {
            e.stopPropagation?.();
            onResetConfirmPermanentDelete();
            onDelete(item);
          }}
          style={({ pressed }) => [
            styles.confirmDeleteBtn,
            {
              backgroundColor: theme.colors.statusDanger,
              opacity: isDeleteDisabled ? 0.45 : pressed ? 0.85 : 1,
            },
          ]}
        >
          <Icon name="Trash2" size={12} color={theme.colors.accentForeground} />
          <Text
            style={{
              fontSize: 11,
              fontWeight: "600",
              color: theme.colors.accentForeground,
            }}
          >
            {t("mail.deleteConfirmShort")}
          </Text>
        </Pressable>
      ) : (
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={isPermanentDelete ? t("mail.deleteForever") : t("mail.trash")}
          disabled={isDeleteDisabled}
          hitSlop={4}
          onHoverIn={() => {
            setDeleteHovered(true);
            onChildHoverIn();
          }}
          onHoverOut={() => {
            setDeleteHovered(false);
            onChildHoverOut();
          }}
          onPress={(e) => {
            e.stopPropagation?.();
            if (isPermanentDelete) {
              onChildHoverIn();
              onRequestConfirmPermanentDelete();
            } else {
              onDelete(item);
            }
          }}
          style={({ pressed }) => [
            styles.hoverIconBtn,
            {
              backgroundColor:
                pressed || deleteHovered ? theme.colors.surface2 : theme.colors.surface0,
              borderColor:
                deleteHovered || isPermanentDelete ? theme.colors.statusDanger : theme.colors.border,
              opacity: isDeleteDisabled ? 0.45 : 1,
            },
          ]}
        >
          <Icon
            name="Trash2"
            size={13}
            color={
              deleteHovered || isPermanentDelete
                ? theme.colors.statusDanger
                : theme.colors.foregroundMuted
            }
          />
        </Pressable>
      )}
    </View>
  );
}

interface SwipeRowActionsProps {
  item: MessageSummary;
  variant: "card" | "table";
  confirmPermanentDelete: boolean;
  onRequestConfirmPermanentDelete: () => void;
  onResetConfirmPermanentDelete: () => void;
  onCloseSwipe: () => void;
  actionsDisabled?: boolean;
  deleteDisabled?: boolean;
  theme: PluginHostProps["theme"];
  onToggleStar: (item: MessageSummary) => void;
  onDelete: (item: MessageSummary) => void;
}

function SwipeRowActions({
  item,
  variant,
  confirmPermanentDelete,
  onRequestConfirmPermanentDelete,
  onResetConfirmPermanentDelete,
  onCloseSwipe,
  actionsDisabled = false,
  deleteDisabled = false,
  theme,
  onToggleStar,
  onDelete,
}: SwipeRowActionsProps) {
  const { t } = useEmailTranslation();
  const isPermanentDelete =
    item.folder === "trash" || item.folder === "spam" || item.folder === "drafts";
  const isDeleteDisabled = actionsDisabled || deleteDisabled;
  const isCard = variant === "card";
  const confirming = isPermanentDelete && confirmPermanentDelete;

  return (
    <View style={styles.swipeActionsRow}>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={item.starred ? t("mail.unstar") : t("mail.star")}
        disabled={actionsDisabled}
        onPress={(e) => {
          e.stopPropagation?.();
          onResetConfirmPermanentDelete();
          onCloseSwipe();
          onToggleStar(item);
        }}
        style={({ pressed }) => [
          styles.swipeActionBtn,
          styles.swipeStarBtn,
          {
            backgroundColor: pressed ? theme.colors.surface1 : theme.colors.surface2,
            borderLeftColor: theme.colors.border,
            opacity: actionsDisabled ? 0.45 : pressed ? 0.85 : 1,
          },
        ]}
      >
        <Icon
          name="Star"
          size={isCard ? 15 : 14}
          color={item.starred ? "#D97706" : theme.colors.foregroundMuted}
        />
        {isCard && (
          <Text
            numberOfLines={1}
            style={[
              styles.swipeActionLabel,
              {
                color: item.starred ? "#D97706" : theme.colors.foreground,
              },
            ]}
          >
            {item.starred ? t("mail.unstar") : t("mail.star")}
          </Text>
        )}
      </Pressable>

      <Pressable
        accessibilityRole="button"
        accessibilityLabel={
          confirming
            ? t("mail.confirmDeleteForever")
            : isPermanentDelete
              ? t("mail.deleteForever")
              : t("mail.trash")
        }
        disabled={isDeleteDisabled}
        onPress={(e) => {
          e.stopPropagation?.();
          if (isPermanentDelete) {
            if (!confirmPermanentDelete) {
              onRequestConfirmPermanentDelete();
              return;
            }
            onResetConfirmPermanentDelete();
            onCloseSwipe();
            onDelete(item);
            return;
          }
          onCloseSwipe();
          onDelete(item);
        }}
        style={({ pressed }) => [
          styles.swipeActionBtn,
          styles.swipeDeleteBtn,
          !isCard && confirming ? styles.swipeConfirmInlineBtn : null,
          {
            backgroundColor: isPermanentDelete
              ? theme.colors.statusDanger
              : pressed
                ? theme.colors.surface1
                : theme.colors.surface2,
            borderLeftColor: isPermanentDelete ? theme.colors.statusDanger : theme.colors.border,
            opacity: isDeleteDisabled ? 0.45 : pressed ? 0.85 : 1,
          },
        ]}
      >
        <Icon
          name="Trash2"
          size={isCard ? 15 : confirming ? 12 : 14}
          color={isPermanentDelete ? theme.colors.accentForeground : theme.colors.statusDanger}
        />
        {isCard ? (
          <Text
            numberOfLines={confirming || !isPermanentDelete ? 1 : 2}
            style={[
              styles.swipeActionLabel,
              isPermanentDelete && !confirming ? styles.swipeActionLabelCompact : null,
              confirming ? styles.swipeConfirmLabel : null,
              {
                color: isPermanentDelete
                  ? theme.colors.accentForeground
                  : theme.colors.statusDanger,
              },
            ]}
          >
            {confirming
              ? t("mail.deleteConfirmShort")
              : isPermanentDelete
                ? t("mail.deleteForever")
                : t("mail.trash")}
          </Text>
        ) : confirming ? (
          <Text
            numberOfLines={1}
            style={[
              styles.swipeActionLabel,
              styles.swipeConfirmLabel,
              { color: theme.colors.accentForeground },
            ]}
          >
            {t("mail.deleteConfirmShort")}
          </Text>
        ) : null}
      </Pressable>
    </View>
  );
}

export interface MessageCardRowProps {
  item: MessageSummary;
  correspondent: string;
  selected: boolean;
  checked: boolean;
  showAccountDot: boolean;
  accountColor?: string;
  locale: string;
  actionsDisabled?: boolean;
  deleteDisabled?: boolean;
  swipeEnabled?: boolean;
  swipeOpen?: boolean;
  onSwipeOpenChange?: (key: string, open: boolean) => void;
  theme: PluginHostProps["theme"];
  onSelect: (item: MessageSummary) => void;
  onToggleCheck: (item: MessageSummary) => void;
  onToggleStar: (item: MessageSummary) => void;
  onDelete: (item: MessageSummary) => void;
}

export const MessageCardRow = memo(function MessageCardRow({
  item,
  correspondent,
  selected,
  checked,
  showAccountDot,
  accountColor,
  locale,
  actionsDisabled = false,
  deleteDisabled = false,
  swipeEnabled = false,
  swipeOpen = false,
  onSwipeOpenChange,
  theme,
  onSelect,
  onToggleCheck,
  onToggleStar,
  onDelete,
}: MessageCardRowProps) {
  const { t } = useEmailTranslation();
  const [confirmPermanentDelete, setConfirmPermanentDelete] = useState(false);

  const resetConfirm = useCallback(() => {
    setConfirmPermanentDelete(false);
  }, []);

  const {
    hovered,
    handlePointerEnter,
    handlePointerLeave,
    handleChildHoverIn,
    handleChildHoverOut,
  } = useRowHover(resetConfirm, swipeEnabled);

  const itemKey = `${item.accountId}:${item.id}`;
  const {
    translateX,
    actionsOpacity,
    panHandlers,
    closeSwipe,
    consumeJustDragged,
    isSwipeOpenOrOffset,
  } = useSwipeRow({
    itemKey,
    enabled: swipeEnabled,
    open: swipeOpen,
    disabled: actionsDisabled,
    onOpenChange: onSwipeOpenChange,
    onClose: resetConfirm,
  });

  useEffect(() => {
    setConfirmPermanentDelete(false);
  }, [itemKey, item.folder]);

  useEffect(() => {
    if (actionsDisabled || deleteDisabled) {
      setConfirmPermanentDelete(false);
    }
  }, [actionsDisabled, deleteDisabled]);

  useEffect(() => {
    if (swipeEnabled && !swipeOpen) {
      setConfirmPermanentDelete(false);
    }
  }, [swipeEnabled, swipeOpen]);

  const showHover = !swipeEnabled && hovered;
  const fontSizeSm = theme.fontSize?.sm ?? 12;
  const isUnread = !item.read;
  const isActive = selected || checked;

  const rowBg = isActive
    ? theme.colors.surface2
    : showHover
      ? theme.colors.surface1
      : theme.colors.surface0;
  const borderColor = isActive
    ? theme.colors.accent
    : showHover
      ? theme.colors.foregroundMuted
      : theme.colors.border;

  const bottomRightReserve = showHover
    ? confirmPermanentDelete
      ? 96
      : 60
    : item.starred
      ? 22
      : 0;

  const handleCardPress = () => {
    if (swipeEnabled && consumeJustDragged()) return;
    if (swipeEnabled && isSwipeOpenOrOffset()) {
      closeSwipe();
      return;
    }
    onSelect(item);
  };

  const handleCardCheckPress = () => {
    if (swipeEnabled && consumeJustDragged()) return;
    onToggleCheck(item);
  };

  const cardInnerContent = (
    <>
      <View style={styles.cardCheckCol}>
        <SelectionCheckbox
          state={checked ? "checked" : "unchecked"}
          accessibilityLabel={checked ? t("mail.deselectMessage") : t("mail.selectMessage")}
          parentHovered={showHover}
          disabled={actionsDisabled}
          theme={theme}
          onHoverIn={swipeEnabled ? undefined : handleChildHoverIn}
          onHoverOut={swipeEnabled ? undefined : handleChildHoverOut}
          onPress={handleCardCheckPress}
        />
      </View>

      <Pressable
        accessibilityRole="button"
        onHoverIn={swipeEnabled ? undefined : handleChildHoverIn}
        onHoverOut={swipeEnabled ? undefined : handleChildHoverOut}
        onPress={handleCardPress}
        style={({ pressed }) => [
          styles.cardBodyPressable,
          { opacity: pressed ? 0.85 : 1 },
        ]}
      >
        <View style={styles.cardTopLine}>
          {showAccountDot && (
            <View
              style={[
                styles.accountTinyDot,
                { backgroundColor: accountColor ?? theme.colors.border },
              ]}
            />
          )}
          {isUnread && (
            <View
              style={[
                styles.unreadDot,
                { backgroundColor: theme.colors.statusSuccess },
              ]}
            />
          )}
          <Text
            numberOfLines={1}
            style={{
              flex: 1,
              fontSize: fontSizeSm + 1,
              fontWeight: isUnread ? "700" : "500",
              color: theme.colors.foreground,
            }}
          >
            {correspondent}
          </Text>
          <Text style={{ fontSize: 11, color: theme.colors.foregroundMuted }}>
            {formatShortDate(item.date, locale)}
          </Text>
        </View>

        <View
          style={[
            styles.cardMidLine,
            !item.snippet && bottomRightReserve > 0
              ? { paddingRight: bottomRightReserve }
              : null,
          ]}
        >
          <Text
            numberOfLines={1}
            style={{
              flex: 1,
              fontSize: fontSizeSm + 1,
              fontWeight: isUnread ? "700" : "400",
              color: theme.colors.foreground,
            }}
          >
            {item.subject || t("mail.noSubject")}
          </Text>
          {item.hasAttachments && (
            <Icon name="Paperclip" size={12} color={theme.colors.foregroundMuted} />
          )}
        </View>

        {item.snippet ? (
          <Text
            numberOfLines={1}
            style={{
              fontSize: fontSizeSm,
              color: theme.colors.foregroundMuted,
              paddingRight: bottomRightReserve,
            }}
          >
            {item.snippet}
          </Text>
        ) : null}
      </Pressable>

      {showHover ? (
        <View style={styles.cardBottomRight}>
          <HoverRowActions
            item={item}
            rowBg={rowBg}
            confirmPermanentDelete={confirmPermanentDelete}
            onRequestConfirmPermanentDelete={() => setConfirmPermanentDelete(true)}
            onResetConfirmPermanentDelete={resetConfirm}
            onChildHoverIn={handleChildHoverIn}
            onChildHoverOut={handleChildHoverOut}
            actionsDisabled={actionsDisabled}
            deleteDisabled={deleteDisabled}
            theme={theme}
            onToggleStar={onToggleStar}
            onDelete={onDelete}
          />
        </View>
      ) : item.starred ? (
        <View pointerEvents="none" style={styles.cardStarIndicator}>
          <Icon name="Star" size={13} color="#D97706" />
        </View>
      ) : null}
    </>
  );

  if (swipeEnabled) {
    return (
      <View
        style={[
          styles.cardSwipeOuter,
          {
            backgroundColor: rowBg,
            borderColor,
          },
        ]}
      >
        <Animated.View
          pointerEvents={swipeOpen ? "auto" : "none"}
          style={[styles.swipeActionsUnderlay, { opacity: actionsOpacity }]}
        >
          <SwipeRowActions
            item={item}
            variant="card"
            confirmPermanentDelete={confirmPermanentDelete}
            onRequestConfirmPermanentDelete={() => setConfirmPermanentDelete(true)}
            onResetConfirmPermanentDelete={resetConfirm}
            onCloseSwipe={closeSwipe}
            actionsDisabled={actionsDisabled}
            deleteDisabled={deleteDisabled}
            theme={theme}
            onToggleStar={onToggleStar}
            onDelete={onDelete}
          />
        </Animated.View>

        <Animated.View
          {...panHandlers}
          style={[
            styles.cardSwipeForeground,
            {
              backgroundColor: rowBg,
              borderLeftColor: borderColor,
              borderLeftWidth: isActive ? 3 : 0,
              transform: [{ translateX }],
            },
          ]}
        >
          {cardInnerContent}
        </Animated.View>
      </View>
    );
  }

  return (
    <View
      onPointerEnter={handlePointerEnter}
      onPointerLeave={handlePointerLeave}
      style={[
        styles.cardRow,
        {
          backgroundColor: rowBg,
          borderColor,
          borderLeftColor: borderColor,
          borderLeftWidth: isActive ? 3 : 1,
        },
      ]}
    >
      {cardInnerContent}
    </View>
  );
});

export interface MessageTableRowProps {
  item: MessageSummary;
  index: number;
  correspondent: string;
  showCorrespondentCol: boolean;
  selected: boolean;
  checked: boolean;
  showAccountDot: boolean;
  accountColor?: string;
  locale: string;
  actionsDisabled?: boolean;
  deleteDisabled?: boolean;
  swipeEnabled?: boolean;
  swipeOpen?: boolean;
  onSwipeOpenChange?: (key: string, open: boolean) => void;
  theme: PluginHostProps["theme"];
  onSelect: (item: MessageSummary) => void;
  onToggleCheck: (item: MessageSummary) => void;
  onToggleStar: (item: MessageSummary) => void;
  onDelete: (item: MessageSummary) => void;
}

export const MessageTableRow = memo(function MessageTableRow({
  item,
  index,
  correspondent,
  showCorrespondentCol,
  selected,
  checked,
  showAccountDot,
  accountColor,
  locale,
  actionsDisabled = false,
  deleteDisabled = false,
  swipeEnabled = false,
  swipeOpen = false,
  onSwipeOpenChange,
  theme,
  onSelect,
  onToggleCheck,
  onToggleStar,
  onDelete,
}: MessageTableRowProps) {
  const { t } = useEmailTranslation();
  const [confirmPermanentDelete, setConfirmPermanentDelete] = useState(false);

  const resetConfirm = useCallback(() => {
    setConfirmPermanentDelete(false);
  }, []);

  const {
    hovered,
    handlePointerEnter,
    handlePointerLeave,
    handleChildHoverIn,
    handleChildHoverOut,
  } = useRowHover(resetConfirm, swipeEnabled);

  const itemKey = `${item.accountId}:${item.id}`;
  const {
    translateX,
    actionsOpacity,
    panHandlers,
    closeSwipe,
    consumeJustDragged,
    isSwipeOpenOrOffset,
  } = useSwipeRow({
    itemKey,
    enabled: swipeEnabled,
    open: swipeOpen,
    disabled: actionsDisabled,
    onOpenChange: onSwipeOpenChange,
    onClose: resetConfirm,
  });

  useEffect(() => {
    setConfirmPermanentDelete(false);
  }, [itemKey, item.folder]);

  useEffect(() => {
    if (actionsDisabled || deleteDisabled) {
      setConfirmPermanentDelete(false);
    }
  }, [actionsDisabled, deleteDisabled]);

  useEffect(() => {
    if (swipeEnabled && !swipeOpen) {
      setConfirmPermanentDelete(false);
    }
  }, [swipeEnabled, swipeOpen]);

  const showHover = !swipeEnabled && hovered;
  const fontSizeSm = theme.fontSize?.sm ?? 12;
  const isUnread = !item.read;
  const isZebra = index % 2 === 1;
  const isActive = selected || checked;

  const rowBg = isActive
    ? theme.colors.surface2
    : showHover
      ? theme.colors.surface2
      : isZebra
        ? theme.colors.surface1
        : theme.colors.surface0;
  const borderLeftColor = isActive
    ? theme.colors.accent
    : showHover
      ? theme.colors.foregroundMuted
      : "transparent";

  const handleTablePress = () => {
    if (swipeEnabled && consumeJustDragged()) return;
    if (swipeEnabled && isSwipeOpenOrOffset()) {
      closeSwipe();
      return;
    }
    onSelect(item);
  };

  const handleTableCheckPress = () => {
    if (swipeEnabled && consumeJustDragged()) return;
    onToggleCheck(item);
  };

  const tableInnerContent = (
    <>
      {/* Multi-select checkbox cell */}
      <View style={styles.colCheck}>
        <SelectionCheckbox
          state={checked ? "checked" : "unchecked"}
          accessibilityLabel={checked ? t("mail.deselectMessage") : t("mail.selectMessage")}
          parentHovered={showHover}
          disabled={actionsDisabled}
          theme={theme}
          onHoverIn={swipeEnabled ? undefined : handleChildHoverIn}
          onHoverOut={swipeEnabled ? undefined : handleChildHoverOut}
          onPress={handleTableCheckPress}
        />
      </View>

      <Pressable
        accessibilityRole="button"
        onHoverIn={swipeEnabled ? undefined : handleChildHoverIn}
        onHoverOut={swipeEnabled ? undefined : handleChildHoverOut}
        onPress={handleTablePress}
        style={({ pressed }) => [
          styles.tableBodyPressable,
          { opacity: pressed ? 0.85 : 1 },
        ]}
      >
        {/* Attachment cell */}
        <View style={styles.colAttach}>
          {item.hasAttachments ? (
            <Icon name="Paperclip" size={12} color={theme.colors.foregroundMuted} />
          ) : null}
        </View>

        {/* Subject cell */}
        <View style={styles.colSubject}>
          {showAccountDot && (
            <View
              style={[
                styles.accountTinyDot,
                { backgroundColor: accountColor ?? theme.colors.border },
              ]}
            />
          )}
          {!showHover && item.starred && <Icon name="Star" size={12} color="#D97706" />}
          {!showCorrespondentCol && isUnread && (
            <View
              style={[
                styles.unreadDot,
                { backgroundColor: theme.colors.statusSuccess },
              ]}
            />
          )}
          <Text
            numberOfLines={1}
            style={{
              flex: 1,
              fontSize: fontSizeSm + 1,
              fontWeight: isUnread ? "700" : "400",
              color: theme.colors.foreground,
            }}
          >
            {item.subject || t("mail.noSubject")}
          </Text>
        </View>

        {/* Correspondents cell (shown in Classic layout) */}
        {showCorrespondentCol && (
          <View style={styles.colCorrespondent}>
            {isUnread && (
              <View
                style={[
                  styles.unreadDot,
                  { backgroundColor: theme.colors.statusSuccess },
                ]}
              />
            )}
            <Text
              numberOfLines={1}
              style={{
                flex: 1,
                fontSize: fontSizeSm + 1,
                fontWeight: isUnread ? "600" : "400",
                color: isUnread ? theme.colors.foreground : theme.colors.foregroundMuted,
              }}
            >
              {correspondent}
            </Text>
          </View>
        )}

        {/* Date cell (hidden behind hover actions when hovered) */}
        <View
          style={[
            styles.colDate,
            !showCorrespondentCol && styles.colDateCompact,
            showHover && { opacity: 0 },
          ]}
        >
          <Text
            numberOfLines={1}
            style={{
              fontSize: fontSizeSm,
              fontWeight: isUnread ? "600" : "400",
              color: isUnread ? theme.colors.foreground : theme.colors.foregroundMuted,
            }}
          >
            {formatShortDate(item.date, locale)}
          </Text>
        </View>
      </Pressable>

      {showHover && (
        <View style={styles.tableBottomRight}>
          <HoverRowActions
            item={item}
            rowBg={rowBg}
            confirmPermanentDelete={confirmPermanentDelete}
            onRequestConfirmPermanentDelete={() => setConfirmPermanentDelete(true)}
            onResetConfirmPermanentDelete={resetConfirm}
            onChildHoverIn={handleChildHoverIn}
            onChildHoverOut={handleChildHoverOut}
            actionsDisabled={actionsDisabled}
            deleteDisabled={deleteDisabled}
            theme={theme}
            onToggleStar={onToggleStar}
            onDelete={onDelete}
          />
        </View>
      )}
    </>
  );

  if (swipeEnabled) {
    return (
      <View
        style={[
          styles.tableSwipeOuter,
          {
            backgroundColor: rowBg,
            borderBottomColor: theme.colors.border,
          },
        ]}
      >
        <Animated.View
          pointerEvents={swipeOpen ? "auto" : "none"}
          style={[styles.swipeActionsUnderlay, { opacity: actionsOpacity }]}
        >
          <SwipeRowActions
            item={item}
            variant="table"
            confirmPermanentDelete={confirmPermanentDelete}
            onRequestConfirmPermanentDelete={() => setConfirmPermanentDelete(true)}
            onResetConfirmPermanentDelete={resetConfirm}
            onCloseSwipe={closeSwipe}
            actionsDisabled={actionsDisabled}
            deleteDisabled={deleteDisabled}
            theme={theme}
            onToggleStar={onToggleStar}
            onDelete={onDelete}
          />
        </Animated.View>

        <Animated.View
          {...panHandlers}
          style={[
            styles.tableSwipeForeground,
            {
              backgroundColor: rowBg,
              borderLeftColor,
              transform: [{ translateX }],
            },
          ]}
        >
          {tableInnerContent}
        </Animated.View>
      </View>
    );
  }

  return (
    <View
      onPointerEnter={handlePointerEnter}
      onPointerLeave={handlePointerLeave}
      style={[
        styles.tableRow,
        {
          backgroundColor: rowBg,
          borderBottomColor: theme.colors.border,
          borderLeftColor,
        },
      ]}
    >
      {tableInnerContent}
    </View>
  );
});

const styles = StyleSheet.create({
  checkboxBox: {
    width: 16,
    height: 16,
    borderRadius: 4,
    borderWidth: 1.5,
    alignItems: "center",
    justifyContent: "center",
  },
  accountTinyDot: {
    width: 6,
    height: 6,
    borderRadius: 2,
  },
  unreadDot: {
    width: 7,
    height: 7,
    borderRadius: 999,
    flexShrink: 0,
  },
  cardRow: {
    position: "relative",
    flexDirection: "row",
    alignItems: "stretch",
    borderRadius: 5,
    borderWidth: 1,
  },
  cardSwipeOuter: {
    position: "relative",
    borderRadius: 5,
    borderWidth: 1,
    overflow: "hidden",
  },
  cardSwipeForeground: {
    position: "relative",
    flexDirection: "row",
    alignItems: "stretch",
  },
  cardCheckCol: {
    paddingLeft: 10,
    paddingTop: 10,
    paddingRight: 8,
    paddingBottom: 8,
    justifyContent: "flex-start",
  },
  cardBodyPressable: {
    flex: 1,
    minWidth: 0,
    paddingVertical: 8,
    paddingRight: 10,
    gap: 3,
  },
  cardTopLine: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
  },
  cardMidLine: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
  },
  cardBottomRight: {
    position: "absolute",
    right: 6,
    bottom: 5,
    zIndex: 2,
  },
  cardStarIndicator: {
    position: "absolute",
    right: 9,
    bottom: 8,
  },
  tableRow: {
    position: "relative",
    flexDirection: "row",
    alignItems: "center",
    height: 36,
    paddingHorizontal: 6,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderLeftWidth: 3,
  },
  tableSwipeOuter: {
    position: "relative",
    height: 36,
    borderBottomWidth: StyleSheet.hairlineWidth,
    overflow: "hidden",
  },
  tableSwipeForeground: {
    position: "relative",
    flexDirection: "row",
    alignItems: "center",
    height: "100%",
    paddingHorizontal: 6,
    borderLeftWidth: 3,
  },
  tableBodyPressable: {
    flex: 1,
    minWidth: 0,
    height: "100%",
    flexDirection: "row",
    alignItems: "center",
  },
  colCheck: {
    width: 28,
    alignItems: "center",
    justifyContent: "center",
  },
  colAttach: {
    width: 22,
    alignItems: "center",
    justifyContent: "center",
  },
  colSubject: {
    flex: 1.55,
    minWidth: 0,
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    paddingRight: 10,
  },
  colCorrespondent: {
    flex: 1,
    minWidth: 0,
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    paddingRight: 10,
  },
  colDate: {
    width: 86,
    alignItems: "flex-end",
    paddingRight: 6,
  },
  colDateCompact: {
    width: 72,
  },
  tableBottomRight: {
    position: "absolute",
    right: 6,
    bottom: 5,
    zIndex: 2,
  },
  hoverActionsPill: {
    flexDirection: "row",
    alignItems: "center",
    gap: 4,
    paddingLeft: 4,
    borderRadius: 5,
  },
  hoverIconBtn: {
    width: 24,
    height: 24,
    borderRadius: 4,
    borderWidth: 1,
    alignItems: "center",
    justifyContent: "center",
  },
  confirmDeleteBtn: {
    flexDirection: "row",
    alignItems: "center",
    gap: 4,
    height: 24,
    paddingHorizontal: 7,
    borderRadius: 4,
  },
  swipeActionsUnderlay: {
    position: "absolute",
    top: 0,
    bottom: 0,
    right: 0,
    width: SWIPE_ACTIONS_WIDTH,
  },
  swipeActionsRow: {
    flex: 1,
    flexDirection: "row",
    alignItems: "stretch",
  },
  swipeActionBtn: {
    height: "100%",
    alignItems: "center",
    justifyContent: "center",
    gap: 3,
    paddingHorizontal: 4,
    borderLeftWidth: StyleSheet.hairlineWidth,
  },
  swipeStarBtn: {
    width: SWIPE_STAR_WIDTH,
  },
  swipeDeleteBtn: {
    width: SWIPE_DELETE_WIDTH,
  },
  swipeConfirmInlineBtn: {
    flexDirection: "row",
    gap: 3,
  },
  swipeActionLabel: {
    fontSize: 11,
    fontWeight: "500",
    textAlign: "center",
  },
  swipeActionLabelCompact: {
    fontSize: 10,
    lineHeight: 12,
    fontWeight: "600",
  },
  swipeConfirmLabel: {
    fontWeight: "700",
  },
});
