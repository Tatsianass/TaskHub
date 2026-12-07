import { useWindowDimensions } from 'react-native';

import { MaxContentWidth } from '@/constants/theme';

/** Window width from which the bottom tab bar turns into a sidebar (iPad, Mac, wide web). */
export const SIDEBAR_MIN_WIDTH = 768;
/** Window width from which the sidebar shows labels next to its icons. */
export const SIDEBAR_LABELS_MIN_WIDTH = 1000;
/** Content width from which the four quadrants are laid out as a 2×2 matrix. */
export const MATRIX_MIN_CONTENT_WIDTH = 640;

export const SIDEBAR_RAIL_WIDTH = 88;
export const SIDEBAR_FULL_WIDTH = 232;
export const MatrixMaxWidth = 1280;

/**
 * Responsive layout derived from the window size (so it follows iPad Split View, Stage Manager
 * and resizable Mac windows, not the device type):
 * - phone / narrow window: bottom tab bar, one quadrant at a time
 * - iPad portrait: icon rail on the left, one centered column
 * - iPad landscape / Mac: full sidebar, Eisenhower matrix as a 2×2 grid
 */
export function useLayout() {
  const { width, height } = useWindowDimensions();
  const showSidebar = width >= SIDEBAR_MIN_WIDTH;
  const sidebarLabels = width >= SIDEBAR_LABELS_MIN_WIDTH;
  const sidebarWidth = !showSidebar ? 0 : sidebarLabels ? SIDEBAR_FULL_WIDTH : SIDEBAR_RAIL_WIDTH;
  const contentWidth = width - sidebarWidth;
  const showMatrix = contentWidth >= MATRIX_MIN_CONTENT_WIDTH;
  const isRegular = width >= SIDEBAR_MIN_WIDTH;
  return {
    width,
    height,
    showSidebar,
    sidebarLabels,
    sidebarWidth,
    contentWidth,
    showMatrix,
    /** Tablet-sized window: sheets become centered dialogs instead of bottom sheets. */
    isRegular,
    /** Max width of a screen's content column. */
    columnMaxWidth: showMatrix ? MatrixMaxWidth : MaxContentWidth,
  };
}
