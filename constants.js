export const SETTINGS_SCHEMA = 'org.gnome.shell.extensions.extract-text';

export const SETTINGS_KEYS = {
  showIndicator: 'show-indicator',
  shortcut: 'ocr-shortcut',
  backend: 'ocr-backend',
  languageProfile: 'language-profile',
  outputMode: 'output-mode',
  saveDirectory: 'save-directory',
  preprocessScale: 'preprocess-scale',
  minConfidence: 'min-confidence',
  timeoutSeconds: 'timeout-seconds',
  showNotifications: 'show-notifications',
};

export const BACKENDS = [
  { id: 'rapidocr', label: 'RapidOCR (PaddleOCR ONNX)' },
  { id: 'paddleocr', label: 'PaddleOCR' },
  { id: 'auto', label: 'Auto' },
];

export const LANGUAGE_PROFILES = [
  { id: 'en', label: 'English' },
  { id: 'latin', label: 'Latin languages' },
  { id: 'ch', label: 'Chinese / English / Japanese' },
  { id: 'japan', label: 'Japanese' },
  { id: 'korean', label: 'Korean' },
  { id: 'eslav', label: 'East Slavic' },
  { id: 'cyrillic', label: 'Cyrillic' },
  { id: 'arabic', label: 'Arabic script' },
  { id: 'devanagari', label: 'Devanagari' },
  { id: 'th', label: 'Thai' },
  { id: 'el', label: 'Greek' },
  { id: 'ta', label: 'Tamil' },
  { id: 'te', label: 'Telugu' },
];

export const OUTPUT_MODES = [
  { id: 'clipboard', label: 'Clipboard' },
  { id: 'file', label: 'Text file' },
  { id: 'both', label: 'Clipboard and text file' },
];
