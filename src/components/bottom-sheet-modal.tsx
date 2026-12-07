import { useEffect, useMemo, useState, type ReactNode } from "react";
import {
  Animated,
  Keyboard,
  KeyboardAvoidingView,
  Modal,
  PanResponder,
  Platform,
  Pressable,
  StyleSheet,
  useWindowDimensions,
  View,
} from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { ThemedView } from "@/components/themed-view";
import { Spacing } from "@/constants/theme";
import { useLayout } from "@/hooks/use-layout";

type Props = {
  visible: boolean;
  onClose: () => void;
  children: ReactNode;
  /** Header content; dragging it down closes the sheet. */
  header: ReactNode;
  maxHeight?: `${number}%`;
};

const CLOSE_DISTANCE = 90;
const CLOSE_VELOCITY = 0.8;

/**
 * Bottom sheet. Closes by tapping the dimmed area or dragging the header down.
 */
export function BottomSheetModal({
  visible,
  onClose,
  children,
  header,
  maxHeight,
}: Props) {
  const [translateY] = useState(() => new Animated.Value(0));
  const { height: windowHeight } = useWindowDimensions();
  const insets = useSafeAreaInsets();
  // Tablet / desktop windows: a centered dialog instead of a full-width bottom sheet.
  const { isRegular } = useLayout();
  const [keyboardHeight, setKeyboardHeight] = useState(0);
  // On iOS the keyboard height is applied manually so the sheet can be capped to the space
  // above the keyboard; otherwise a tall form slides up under the status bar.
  useEffect(() => {
    if (Platform.OS !== "ios") return;
    const show = Keyboard.addListener("keyboardWillChangeFrame", (e) =>
      setKeyboardHeight(Math.max(0, windowHeight - e.endCoordinates.screenY)),
    );
    const hide = Keyboard.addListener("keyboardWillHide", () =>
      setKeyboardHeight(0),
    );
    return () => {
      show.remove();
      hide.remove();
    };
  }, [windowHeight]);
  const sheetMaxHeight = maxHeight
    ? Math.min(
        (parseFloat(maxHeight) / 100) * windowHeight,
        windowHeight - keyboardHeight - insets.top - Spacing.two,
      )
    : undefined;
  useEffect(() => {
    if (visible) translateY.setValue(0);
  }, [visible, translateY]);

  const panResponder = useMemo(
    () =>
      PanResponder.create({
        onMoveShouldSetPanResponder: (_, g) =>
          g.dy > 6 && Math.abs(g.dy) > Math.abs(g.dx),
        onPanResponderMove: (_, g) => translateY.setValue(Math.max(0, g.dy)),
        onPanResponderRelease: (_, g) => {
          if (g.dy > CLOSE_DISTANCE || g.vy > CLOSE_VELOCITY) {
            onClose();
          } else {
            Animated.spring(translateY, {
              toValue: 0,
              useNativeDriver: true,
            }).start();
          }
        },
        onPanResponderTerminate: () =>
          Animated.spring(translateY, {
            toValue: 0,
            useNativeDriver: true,
          }).start(),
      }),
    [translateY, onClose],
  );

  return (
    <Modal
      visible={visible}
      animationType="slide"
      transparent
      onRequestClose={onClose}
    >
      <KeyboardAvoidingView
        style={[
          styles.backdrop,
          isRegular && styles.backdropCentered,
          Platform.OS === "ios" && { paddingBottom: keyboardHeight },
        ]}
        behavior={undefined}
      >
        <Pressable style={StyleSheet.absoluteFill} onPress={onClose} />
        <Animated.View
          style={[
            sheetMaxHeight ? { maxHeight: sheetMaxHeight } : null,
            isRegular && styles.dialogWrapper,
            { transform: [{ translateY }] },
          ]}
        >
          <ThemedView style={[styles.sheet, isRegular && styles.dialog]}>
            <View {...panResponder.panHandlers}>{header}</View>
            {children}
          </ThemedView>
        </Animated.View>
      </KeyboardAvoidingView>
    </Modal>
  );
}

const styles = StyleSheet.create({
  backdrop: {
    flex: 1,
    justifyContent: "flex-end",
    backgroundColor: "rgba(20,22,28,0.25)",
  },
  backdropCentered: {
    justifyContent: "center",
    alignItems: "center",
    padding: Spacing.four,
  },
  dialogWrapper: {
    width: "100%",
    maxWidth: 560,
  },
  dialog: {
    borderRadius: Spacing.four,
    overflow: "hidden",
  },
  sheet: {
    flexShrink: 1,
    borderTopLeftRadius: Spacing.four,
    borderTopRightRadius: Spacing.four,
  },
});
