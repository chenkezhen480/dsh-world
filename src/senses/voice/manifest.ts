export interface VoiceAsset {
  id: string;
  label: string;
  filename: string;
  url: string;
  size: number;
  sha256: string;
  archive?: 'tar.bz2';
  extractDir?: string;
}

export interface VoiceModelOption {
  id: string;
  label: string;
  description: string;
  archive: VoiceAsset;
}

export const VOICE_MODELS: readonly VoiceModelOption[] = Object.freeze([
  {
    id: 'x-asr-160ms-punct-int8',
    label: 'X-ASR 160ms 中英流式（推荐）',
    description: '127.7 MB int8，中英混说 + 自动标点，纯 CPU 0 显存',
    archive: {
      id: 'x-asr-160ms-punct-int8',
      label: 'X-ASR 160ms 中英流式模型',
      filename: 'sherpa-onnx-x-asr-160ms-streaming-zipformer-transducer-zh-en-punct-int8-2026-06-05.tar.bz2',
      url: 'https://github.com/k2-fsa/sherpa-onnx/releases/download/asr-models/sherpa-onnx-x-asr-160ms-streaming-zipformer-transducer-zh-en-punct-int8-2026-06-05.tar.bz2',
      size: 133_898_007,
      sha256: '8a6fca056e1a342546edd78be4d50274e2c01898e7b8ae8fc336f6410319c399',
      archive: 'tar.bz2',
      extractDir: 'sherpa-onnx-x-asr-160ms-streaming-zipformer-transducer-zh-en-punct-int8-2026-06-05',
    },
  },
  {
    id: 'multi-zh-hans-int8',
    label: 'Zipformer 中文轻量版',
    description: '59.2 MB int8，中文多口音，更省磁盘与内存',
    archive: {
      id: 'multi-zh-hans-int8',
      label: 'Zipformer 中文轻量模型',
      filename: 'sherpa-onnx-streaming-zipformer-multi-zh-hans-int8-2023-12-13.tar.bz2',
      url: 'https://github.com/k2-fsa/sherpa-onnx/releases/download/asr-models/sherpa-onnx-streaming-zipformer-multi-zh-hans-int8-2023-12-13.tar.bz2',
      size: 62_041_550,
      sha256: '1a6a02447bc3e7904ff285e40446ca8f368a951f0c64ae435d389a3592faaea1',
      archive: 'tar.bz2',
      extractDir: 'sherpa-onnx-streaming-zipformer-multi-zh-hans-int8-2023-12-13',
    },
  },
]);

export const VOICE_VAD_ASSET: VoiceAsset = Object.freeze({
  id: 'silero-vad',
  label: 'Silero VAD 语音检测',
  filename: 'silero_vad.onnx',
  url: 'https://github.com/k2-fsa/sherpa-onnx/releases/download/asr-models/silero_vad.onnx',
  size: 643_854,
  sha256: '9e2449e1087496d8d4caba907f23e0bd3f78d91fa552479bb9c23ac09cbb1fd6',
});

export const VOICE_DENOISE_ASSET: VoiceAsset = Object.freeze({
  id: 'gtcrn-simple',
  label: 'GTCRN 流式降噪',
  filename: 'gtcrn_simple.onnx',
  url: 'https://github.com/k2-fsa/sherpa-onnx/releases/download/speech-enhancement-models/gtcrn_simple.onnx',
  size: 535_638,
  sha256: 'e77603ac0c23dac3227dd2d7135b3a585cbee2679048aecfa886657d3ae1b534',
});

export const VOICE_SPEAKER_ASSET: VoiceAsset = Object.freeze({
  id: '3dspeaker-campplus',
  label: '3D-Speaker 声纹核对',
  filename: '3dspeaker_speech_campplus_sv_zh-cn_16k-common.onnx',
  url: 'https://github.com/k2-fsa/sherpa-onnx/releases/download/speaker-recongition-models/3dspeaker_speech_campplus_sv_zh-cn_16k-common.onnx',
  size: 28_281_139,
  sha256: 'e6af4d4c444f3dab01d991bb9b7d5af98eb979e329f6c8880a19d5553561ed25',
});

export function resolveVoiceModel(modelId?: string): VoiceModelOption {
  return VOICE_MODELS.find(entry => entry.id === modelId) ?? VOICE_MODELS[0]!;
}
