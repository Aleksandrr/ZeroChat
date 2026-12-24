/**
 * GalleryViewer - Full-screen image gallery with navigation and zoom
 * Displays all images from the current chat, not just a single message
 *
 * Исправления:
 * 1. Корректное преобразование координат для double tap (увеличение в точке касания)
 * 2. Плавный pinch-to-zoom с сохранением точки под пальцами
 * 3. Масштаб сбрасывается при перелистывании
 */

import * as DialogPrimitive from '@radix-ui/react-dialog';
import { VisuallyHidden } from '@radix-ui/react-visually-hidden';
import { ChevronLeft, ChevronRight, Download, Maximize, Minimize, RotateCcw, X } from 'lucide-react';
import { useEffect, useRef } from 'react';

import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogOverlay,
  DialogPortal,
} from '@/components/ui/dialog';
import { useImageGallery } from '@/contexts/ImageGalleryContext';
import { t } from '@/i18n';
import { fileLogger } from '@/lib/utils/file-logger';

import { useGalleryGestures } from './useGalleryGestures';

// Константы для жестов

export function GalleryViewer() {
  const {
    isOpen,
    images,
    currentIndex,
    zoomLevel,
    closeGallery,
    goToNext,
    goToPrev,
    zoomIn,
    zoomOut,
    resetZoom,
    setZoomLevel,
  } = useImageGallery();

  const currentImage = images[currentIndex];
  const hasMultiple = images.length > 1;
  const canGoPrev = currentIndex > 0;
  const canGoNext = currentIndex < images.length - 1;

  const containerRef = useRef<HTMLDivElement>(null);

  const {
    pan,
    imageRef,
    handleMouseDown,
    handleTouchStart,
    handleTouchMove,
    handleTouchEnd,
  } = useGalleryGestures({
    zoomLevel,
    setZoomLevel,
    resetZoom,
    currentIndex,
    isOpen,
    canGoPrev,
    canGoNext,
    goToPrev,
    goToNext,
  });



  // Фокус на контейнере при открытии
  useEffect(() => {
    if (isOpen && containerRef.current) {
      containerRef.current.focus();
    }
  }, [isOpen]);


  // Обработчик клавиатуры
  const handleKeyDown = (e: React.KeyboardEvent) => {
    e.stopPropagation();
    if (e.key === 'Escape') {
      closeGallery();
    } else if (e.key === 'ArrowLeft' && canGoPrev) {
      e.preventDefault();
      goToPrev();
    } else if (e.key === 'ArrowRight' && canGoNext) {
      e.preventDefault();
      goToNext();
    } else if (e.key === '+' || e.key === '=') {
      e.preventDefault();
      zoomIn();
    } else if (e.key === '-' || e.key === '_') {
      e.preventDefault();
      zoomOut();
    } else if (e.key === '0') {
      e.preventDefault();
      resetZoom();
    }
  };

  // Скачивание изображения
  const handleDownload = () => {
    if (!currentImage?.data) return;
    const url = `data:${currentImage.mimeType};base64,${currentImage.data}`;
    if (url) {
      fileLogger.logDownloadStart(currentImage.id, currentImage.fileName, currentImage.size);
      const a = document.createElement('a');
      a.href = url;
      a.download = currentImage.fileName;
      a.click();
      fileLogger.logDownloadComplete(currentImage.id, currentImage.fileName, 0);
    }
  };




  // URL изображения
  const imageUrl = currentImage?.data
    ? `data:${currentImage.mimeType};base64,${currentImage.data}`
    : null;

  if (!isOpen || !currentImage || !imageUrl) {
    return null;
  }

  return (
    <Dialog open={isOpen} onOpenChange={closeGallery}>
      <DialogPortal>
        <DialogOverlay className="fixed inset-0 bg-black/90" />
        <DialogPrimitive.Content
          ref={containerRef}
          className="fixed inset-0 flex items-center justify-center bg-transparent border-none shadow-none p-0 z-50 outline-none"
          tabIndex={0}
          onKeyDown={handleKeyDown}
        >
          <DialogPrimitive.Title>
            <VisuallyHidden>{t('gallery.title')}</VisuallyHidden>
          </DialogPrimitive.Title>
          <DialogPrimitive.Description>
            <VisuallyHidden>{t('gallery.description')}</VisuallyHidden>
          </DialogPrimitive.Description>

          {/* Изображение с поддержкой жестов */}
          {/* eslint-disable-next-line jsx-a11y/no-noninteractive-element-interactions -- жестовая поверхность пан/зум; клавиатурная навигация — кнопками диалога */}
          <img
            ref={imageRef}
            src={imageUrl}
            alt={currentImage.fileName}
            className="object-contain cursor-grab active:cursor-grabbing transition-transform duration-200 ease-out touch-none"
            style={{
              transform: `translate(${pan.x}px, ${pan.y}px) scale(${zoomLevel})`,
            }}
            onMouseDown={handleMouseDown}
            onTouchStart={handleTouchStart}
            onTouchMove={handleTouchMove}
            onTouchEnd={handleTouchEnd}
            draggable={false}
          />

          {/* Кнопка закрытия */}
          <button
            onClick={closeGallery}
            className="fixed top-4 right-4 z-50 p-2 rounded-full bg-white/95 hover:bg-white text-black transition-all duration-200 shadow-lg focus:outline-none focus:ring-2 focus:ring-white/50"
            aria-label={t('common.close')}
          >
            <X className="h-5 w-5" />
          </button>

          {/* Навигационные кнопки */}
          {hasMultiple && (
            <>
              <button
                onClick={goToPrev}
                disabled={!canGoPrev}
                className="fixed left-4 top-1/2 -translate-y-1/2 z-50 p-3 rounded-full bg-white/90 hover:bg-white text-black transition-all duration-200 shadow-lg disabled:opacity-30 disabled:cursor-not-allowed focus:outline-none focus:ring-2 focus:ring-white/50"
                aria-label={t('gallery.prev')}
              >
                <ChevronLeft className="h-8 w-8" />
              </button>
              <button
                onClick={goToNext}
                disabled={!canGoNext}
                className="fixed right-4 top-1/2 -translate-y-1/2 z-50 p-3 rounded-full bg-white/90 hover:bg-white text-black transition-all duration-200 shadow-lg disabled:opacity-30 disabled:cursor-not-allowed focus:outline-none focus:ring-2 focus:ring-white/50"
                aria-label={t('gallery.next')}
              >
                <ChevronRight className="h-8 w-8" />
              </button>
            </>
          )}

          {/* Панель управления */}
          <div className="fixed bottom-4 left-1/2 -translate-x-1/2 z-50 flex items-center gap-2 p-2 rounded-lg bg-white/95 shadow-lg">
            <Button
              variant="ghost"
              size="icon"
              onClick={zoomOut}
              disabled={zoomLevel <= 0.5}
              className="h-9 w-9 bg-transparent hover:bg-black/10 text-black disabled:opacity-30"
              aria-label={t('gallery.zoomOut')}
            >
              <Minimize className="h-4 w-4" />
            </Button>
            <span className="text-sm font-medium text-black min-w-15 text-center">
              {Math.round(zoomLevel * 100)}%
            </span>
            <Button
              variant="ghost"
              size="icon"
              onClick={zoomIn}
              disabled={zoomLevel >= 5}
              className="h-9 w-9 bg-transparent hover:bg-black/10 text-black disabled:opacity-30"
              aria-label={t('gallery.zoomIn')}
            >
              <Maximize className="h-4 w-4" />
            </Button>
            <Button
              variant="ghost"
              size="icon"
              onClick={resetZoom}
              disabled={zoomLevel === 1}
              className="h-9 w-9 bg-transparent hover:bg-black/10 text-black disabled:opacity-30"
              aria-label={t('gallery.resetZoom')}
            >
              <RotateCcw className="h-4 w-4" />
            </Button>
            <Button
              variant="ghost"
              size="icon"
              onClick={handleDownload}
              className="h-9 w-9 bg-transparent hover:bg-black/10 text-black"
              aria-label={t('access.download')}
            >
              <Download className="h-4 w-4" />
            </Button>
          </div>

          {/* Счетчик изображений */}
          {hasMultiple && (
            <div className="fixed top-4 left-1/2 -translate-x-1/2 z-50 px-3 py-1.5 rounded-full bg-black/60 text-white text-sm font-medium">
              {currentIndex + 1} / {images.length}
            </div>
          )}
        </DialogPrimitive.Content>
      </DialogPortal>
    </Dialog>
  );
}