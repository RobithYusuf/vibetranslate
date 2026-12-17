import { Loader2, Check, X } from 'lucide-react';
import { TranslationStatus } from '@/types';
import { STATUS_MESSAGES } from '@/utils/constants';

interface TranslatingOverlayProps {
  isVisible: boolean;
  status: TranslationStatus;
  error?: string | null;
}

export default function TranslatingOverlay({
  isVisible,
  status,
  error,
}: TranslatingOverlayProps) {
  if (!isVisible && status === 'idle') return null;

  const getIcon = () => {
    switch (status) {
      case 'done':
        return <Check size={20} className="text-accent" />;
      case 'error':
        return <X size={20} className="text-danger" />;
      default:
        return <Loader2 size={20} className="text-accent animate-spin" />;
    }
  };

  const getMessage = () => {
    if (status === 'error' && error) {
      return error;
    }
    return STATUS_MESSAGES[status] || '';
  };

  return (
    <div className="overlay-notification vt-drop">
      <div className="flex items-center gap-3">
        {getIcon()}
        <span
          className={`text-sm ${
            status === 'error' ? 'text-danger' : 'text-hud-ink'
          }`}
        >
          {getMessage()}
        </span>
      </div>
    </div>
  );
}
