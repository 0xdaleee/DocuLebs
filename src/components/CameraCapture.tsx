/// <reference types="vite/client" />
import { useEffect, useId, useRef } from 'react';
import { useCameraStream } from '../hooks/useCameraStream';
import styles from './CameraCapture.module.css';

interface CameraCaptureProps {
  onCaptureFile: (file: File) => void;
  onFallbackFiles: (files: File[]) => void;
  onClose: () => void;
}

export function CameraCapture({ onCaptureFile, onFallbackFiles, onClose }: CameraCaptureProps) {
  const { stream, status, errorMessage } = useCameraStream(true);
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const fallbackInputId = useId();

  useEffect(() => {
    if (videoRef.current && stream) {
      videoRef.current.srcObject = stream;
    }
  }, [stream]);

  const handleCapture = () => {
    const video = videoRef.current;
    if (!video || video.videoWidth === 0 || video.videoHeight === 0) return;
    const canvas = document.createElement('canvas');
    canvas.width = video.videoWidth;
    canvas.height = video.videoHeight;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    ctx.drawImage(video, 0, 0);
    canvas.toBlob(
      (blob) => {
        if (!blob) return;
        const file = new File([blob], `camera-scan-${Date.now()}.jpg`, { type: 'image/jpeg' });
        onCaptureFile(file);
      },
      'image/jpeg',
      0.94,
    );
  };

  if (status === 'unavailable') {
    return (
      <div className={styles.wrapper}>
        <div className={styles.fallbackBox}>
          <h2>Camera unavailable</h2>
          <p>{errorMessage}</p>
          <div className={styles.controls}>
            <label htmlFor={fallbackInputId} className={styles.shutter}>
              Choose photo
            </label>
            <input
              id={fallbackInputId}
              type="file"
              accept="image/*"
              capture="environment"
              className={styles.hiddenInput}
              onChange={(e) => {
                const files = Array.from(e.target.files ?? []);
                e.target.value = '';
                if (files.length > 0) onFallbackFiles(files);
              }}
            />
            <button type="button" className={styles.secondary} onClick={onClose}>
              Back
            </button>
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className={styles.wrapper}>
      <video ref={videoRef} autoPlay playsInline muted className={styles.video} />
      <div className={styles.controls}>
        <button
          type="button"
          className={styles.shutter}
          onClick={handleCapture}
          disabled={status !== 'ready'}
        >
          Capture page
        </button>
        <button type="button" className={styles.secondary} onClick={onClose}>
          Cancel
        </button>
      </div>
    </div>
  );
}
