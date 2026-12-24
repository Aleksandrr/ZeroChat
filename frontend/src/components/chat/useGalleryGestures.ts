/**
 * Gesture engine for the gallery viewer: mouse pan, touch pan, pinch zoom
 * (anchored to a fixed image point), double-tap zoom, swipe navigation and
 * wheel zoom/navigation. Extracted from GalleryViewer.tsx (RULES.md §1.11).
 */

import { useCallback,useEffect, useRef, useState } from 'react';

const DOUBLE_TAP_DELAY = 300; // мс
const DOUBLE_TAP_SCALE = 3; // целевой масштаб при двойном тапе
const SWIPE_THRESHOLD = 50; // минимальное расстояние для свайпа
const PINCH_THRESHOLD = 5; // минимальное изменение расстояния для срабатывания pinch
const WHEEL_ZOOM_SENSITIVITY = 0.005; // чувствительность колесика
const PINCH_ZOOM_SENSITIVITY = 0.01; // чувствительность pinch

export interface UseGalleryGesturesParams {
  zoomLevel: number;
  setZoomLevel: (z: number) => void;
  resetZoom: () => void;
  currentIndex: number;
  isOpen: boolean;
  canGoPrev: boolean;
  canGoNext: boolean;
  goToPrev: () => void;
  goToNext: () => void;
}

export function useGalleryGestures({
  zoomLevel,
  setZoomLevel,
  resetZoom,
  currentIndex,
  isOpen,
  canGoPrev,
  canGoNext,
  goToPrev,
  goToNext,
}: UseGalleryGesturesParams) {
  // Состояние для панорамирования
  const [pan, setPan] = useState({ x: 0, y: 0 });
  const [isDragging, setIsDragging] = useState(false);
  const dragStartRef = useRef<{ x: number; y: number } | null>(null);
  const panStartRef = useRef<{ x: number; y: number } | null>(null);
  const imageRef = useRef<HTMLImageElement>(null);

  // Состояние для touch-жестов
  const [isTouchPanning, setIsTouchPanning] = useState(false);
  const touchPanStartRef = useRef<{ x: number; y: number } | null>(null);
  const touchPanStartPosRef = useRef<{ x: number; y: number } | null>(null);

  // Для распознавания двойного тапа
  const lastTapRef = useRef<{ time: number; x: number; y: number } | null>(null);

  // Для pinch-жеста - исправлено: храним точку на изображении, а не midpoint
  const pinchStateRef = useRef<{
    initialDistance: number | null;
    initialZoom: number;
    initialPan: { x: number; y: number };
    imagePoint: { x: number; y: number } | null; // точка на изображении, которая должна оставаться под пальцами
  }>({
    initialDistance: null,
    initialZoom: 1,
    initialPan: { x: 0, y: 0 },
    imagePoint: null,
  });

  // Для свайпа
  const touchStartRef = useRef<{
    x1: number; y1: number;
    x2: number | null; y2: number | null;
    time: number
  } | null>(null);

  // Сброс масштаба и панорамирования при смене изображения
  useEffect(() => {
    resetZoom();
    setPan({ x: 0, y: 0 });
  }, [currentIndex, resetZoom]);

  // Сброс панорамирования при зуме 1x
  useEffect(() => {
    if (zoomLevel === 1) {
      setPan({ x: 0, y: 0 });
    }
  }, [zoomLevel]);

  // Глобальный обработчик колесика мыши с плавным масштабированием
  useEffect(() => {
    if (!isOpen) return;

    const handleWheel = (e: WheelEvent) => {
      e.preventDefault();

      if (e.ctrlKey) {
        // Плавное масштабирование с Ctrl
        const delta = -e.deltaY * WHEEL_ZOOM_SENSITIVITY;
        const newZoom = Math.max(0.5, Math.min(5, zoomLevel + delta));
        setZoomLevel(newZoom);
      } else {
        // Навигация свайпом колесика
        if (e.deltaX < 0 || e.deltaY < 0) {
          if (canGoPrev) goToPrev();
        } else if (e.deltaX > 0 || e.deltaY > 0) {
          if (canGoNext) goToNext();
        }
      }
    };

    document.addEventListener('wheel', handleWheel, { passive: false });

    return () => {
      document.removeEventListener('wheel', handleWheel);
    };
  }, [isOpen, canGoPrev, canGoNext, goToPrev, goToNext, zoomLevel, setZoomLevel]);

  // === Обработчики для мыши (панорамирование) ===
  const handleMouseDown = (e: React.MouseEvent) => {
    if (zoomLevel <= 1) return;
    e.preventDefault();
    setIsDragging(true);
    dragStartRef.current = { x: e.clientX, y: e.clientY };
    panStartRef.current = { x: pan.x, y: pan.y };
  };

  const handleMouseMove = useCallback((e: MouseEvent) => {
    if (!isDragging || !dragStartRef.current || !panStartRef.current) return;

    const deltaX = e.clientX - dragStartRef.current.x;
    const deltaY = e.clientY - dragStartRef.current.y;

    setPan({
      x: panStartRef.current.x + deltaX,
      y: panStartRef.current.y + deltaY,
    });
  }, [isDragging]);

  const handleMouseUp = useCallback(() => {
    setIsDragging(false);
    dragStartRef.current = null;
    panStartRef.current = null;
  }, []);

  // Глобальные слушатели для мыши
  useEffect(() => {
    if (!isDragging) return;

    document.addEventListener('mousemove', handleMouseMove);
    document.addEventListener('mouseup', handleMouseUp);
    return () => {
      document.removeEventListener('mousemove', handleMouseMove);
      document.removeEventListener('mouseup', handleMouseUp);
    };
  }, [isDragging, handleMouseMove, handleMouseUp]);

  // === Утилиты для преобразования координат (ИСПРАВЛЕНО) ===
  /**
   * Преобразует экранные координаты в координаты изображения
   * относительно левого верхнего угла (0,0) трансформации
   */
  const getImagePointFromClientPoint = (clientX: number, clientY: number): { x: number; y: number } | null => {
    if (!imageRef.current) return null;
    const rect = imageRef.current.getBoundingClientRect();
    
    // Координаты внутри элемента изображения (0..width, 0..height)
    const elementX = clientX - rect.left;
    const elementY = clientY - rect.top;
    
    // Преобразуем в координаты изображения с учётом текущего масштаба и pan
    // Важно: точка (0,0) трансформации — это левый верхний угол
    const imageX = (elementX - pan.x) / zoomLevel;
    const imageY = (elementY - pan.y) / zoomLevel;
    
    return { x: imageX, y: imageY };
  };

  /**
   * Устанавливает новый масштаб так, чтобы точка изображения imagePoint
   * осталась под экранными координатами clientX, clientY
   */
  const setZoomAtPoint = (newZoom: number, clientX: number, clientY: number, fixedImagePoint?: { x: number; y: number }) => {
    // Если не передана фиксированная точка, вычисляем текущую
    const imagePoint = fixedImagePoint || getImagePointFromClientPoint(clientX, clientY);
    if (!imagePoint) return;

    // Вычисляем новый pan так, чтобы точка изображения осталась под пальцем
    // Формула: clientXY = imageX * newZoom + newPanX
    // Отсюда: newPanX = clientX - imageX * newZoom
    const newPanX = clientX - imagePoint.x * newZoom;
    const newPanY = clientY - imagePoint.y * newZoom;

    setZoomLevel(newZoom);
    setPan({ x: newPanX, y: newPanY });
  };

  // === Обработчики touch-событий ===
  const handleTouchStart = (e: React.TouchEvent) => {
    const touches = e.touches;

    if (touches.length === 1) {
      const touch = touches[0];
      if (!touch) return;

      const now = Date.now();
      const { clientX, clientY } = touch;

      // Проверка на двойной тап
      if (lastTapRef.current) {
        const { time, x, y } = lastTapRef.current;
        const timeDiff = now - time;
        const distance = Math.hypot(clientX - x, clientY - y);

        if (timeDiff < DOUBLE_TAP_DELAY && distance < 30) {
          e.preventDefault();
          // Toggle между 1x и DOUBLE_TAP_SCALE с зумом в точку касания
          if (Math.abs(zoomLevel - 1) < 0.1) {
            setZoomAtPoint(DOUBLE_TAP_SCALE, clientX, clientY);
          } else {
            resetZoom();
          }
          lastTapRef.current = null;
          return;
        }
      }

      lastTapRef.current = { time: now, x: clientX, y: clientY };

      touchStartRef.current = {
        x1: clientX,
        y1: clientY,
        x2: null,
        y2: null,
        time: now
      };

      if (zoomLevel > 1) {
        e.preventDefault();
        setIsTouchPanning(true);
        touchPanStartRef.current = { x: clientX, y: clientY };
        touchPanStartPosRef.current = { x: pan.x, y: pan.y };
      }
    } else if (touches.length === 2) {
      const touch1 = touches[0];
      const touch2 = touches[1];
      if (!touch1 || !touch2) return;

      const distance = Math.hypot(
        touch2.clientX - touch1.clientX,
        touch2.clientY - touch1.clientY
      );

      // Вычисляем точку между пальцами (центр жеста)
      const midPoint = {
        x: (touch1.clientX + touch2.clientX) / 2,
        y: (touch1.clientY + touch2.clientY) / 2,
      };

      // Находим точку на изображении, соответствующую центру между пальцами
      const imagePoint = getImagePointFromClientPoint(midPoint.x, midPoint.y);

      pinchStateRef.current = {
        initialDistance: distance,
        initialZoom: zoomLevel,
        initialPan: { x: pan.x, y: pan.y },
        imagePoint: imagePoint, // фиксируем точку на весь жест
      };

      touchStartRef.current = {
        x1: touch1.clientX,
        y1: touch1.clientY,
        x2: touch2.clientX,
        y2: touch2.clientY,
        time: Date.now()
      };

      lastTapRef.current = null;
    }
  };

  const handleTouchMove = (e: React.TouchEvent) => {
    const touches = e.touches;

    if (touches.length === 1 && isTouchPanning && touchPanStartRef.current && touchPanStartPosRef.current) {
      e.preventDefault();
      const touch = touches[0];
      if (!touch) return;
      const deltaX = touch.clientX - touchPanStartRef.current.x;
      const deltaY = touch.clientY - touchPanStartRef.current.y;
      setPan({
        x: touchPanStartPosRef.current.x + deltaX,
        y: touchPanStartPosRef.current.y + deltaY,
      });
    } else if (touches.length === 2 && pinchStateRef.current.initialDistance !== null && pinchStateRef.current.imagePoint) {
      e.preventDefault();

      const touch1 = touches[0];
      const touch2 = touches[1];
      if (!touch1 || !touch2) return;

      const currentDistance = Math.hypot(
        touch2.clientX - touch1.clientX,
        touch2.clientY - touch1.clientY
      );

      const delta = currentDistance - pinchStateRef.current.initialDistance;

      if (Math.abs(delta) > PINCH_THRESHOLD) {
        // Вычисляем новый масштаб относительно начального
        const scaleFactor = 1 + delta * PINCH_ZOOM_SENSITIVITY;
        let newZoom = pinchStateRef.current.initialZoom * scaleFactor;
        newZoom = Math.max(0.5, Math.min(5, newZoom));

        // Вычисляем новый центр между пальцами
        const midPoint = {
          x: (touch1.clientX + touch2.clientX) / 2,
          y: (touch1.clientY + touch2.clientY) / 2,
        };

        // Используем фиксированную точку на изображении для вычисления нового pan
        // Формула: midPoint = imagePoint * newZoom + newPan
        // Отсюда: newPan = midPoint - imagePoint * newZoom
        const newPanX = midPoint.x - pinchStateRef.current.imagePoint.x * newZoom;
        const newPanY = midPoint.y - pinchStateRef.current.imagePoint.y * newZoom;

        setPan({ x: newPanX, y: newPanY });
        setZoomLevel(newZoom);
      }
    }
  };

  const handleTouchEnd = (e: React.TouchEvent) => {
    const touches = e.touches;

    if (touches.length === 0 && touchStartRef.current) {
      if (!isTouchPanning) {
        const startX = touchStartRef.current.x1;
        const startY = touchStartRef.current.y1;
        const changedTouch = e.changedTouches[0];

        if (changedTouch) {
          const endX = changedTouch.clientX;
          const endY = changedTouch.clientY;
          const deltaX = endX - startX;
          const deltaY = endY - startY;
          const deltaTime = Date.now() - touchStartRef.current.time;

          if (Math.abs(deltaX) > Math.abs(deltaY) && Math.abs(deltaX) > SWIPE_THRESHOLD && deltaTime < 500) {
            if (deltaX < 0 && canGoNext) {
              goToNext();
            } else if (deltaX > 0 && canGoPrev) {
              goToPrev();
            }
          }
        }
      }

      touchStartRef.current = null;
      setIsTouchPanning(false);
      touchPanStartRef.current = null;
      touchPanStartPosRef.current = null;
    }

    if (touches.length < 2) {
      pinchStateRef.current.initialDistance = null;
      pinchStateRef.current.imagePoint = null;
    }
  };

  return {
    pan,
    isDragging,
    isTouchPanning,
    imageRef,
    handleMouseDown,
    handleTouchStart,
    handleTouchMove,
    handleTouchEnd,
  };
}
