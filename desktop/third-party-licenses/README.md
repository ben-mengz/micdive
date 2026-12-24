# Supplemental third-party license texts for desktop installers

These upstream texts supplement the license/notice files shipped by the Python wheels and other bundled software. They do not replace those files.

- `silero-vad-LICENSE.txt`: [Silero VAD upstream MIT license](https://github.com/snakers4/silero-vad/blob/446da2ad95fc90d67a3b12e12ea3f5410b9b3ec4/LICENSE). The bundled ONNX file is from [deepghs/silero-vad-onnx](https://huggingface.co/deepghs/silero-vad-onnx/blob/main/silero_vad.onnx), which identifies MIT and the upstream source; its published SHA-256 matches `desktop/scripts/prepare-python.mjs`.
- `sherpa-onnx-2.0.4-LICENSE.txt`: [sherpa-onnx v2.0.4 license](https://github.com/k2-fsa/sherpa-onnx/blob/v2.0.4/LICENSE). It matches the license in the sherpa-onnx 2.0.4 wheel; the separate sherpa-onnx-core 2.0.4 metadata refers to the same project and Apache-2.0 but has no separate license file in its wheel.
- `pyobjc-13.1-LICENSE.txt`: [pyobjc-core v13.1 license](https://github.com/ronaldoussoren/pyobjc/blob/v13.1/pyobjc-core/License.txt) and [pyobjc-framework-ApplicationServices v13.1 license](https://github.com/ronaldoussoren/pyobjc/blob/v13.1/pyobjc-framework-ApplicationServices/License.txt) are byte-identical. PyObjC is used only on macOS.
- `sensevoicesmall-MODEL_LICENSE.md`: [SenseVoiceSmall model license and clarification](https://github.com/QwenAudio/SenseVoice/blob/995f3f014d60436dd3f0272b1cad4daa6a46d35c/MODEL_LICENSE.md), from the original author. The weights themselves are downloaded, not bundled.

The version-specific wheel texts correspond to the tested builds. Recheck license files and requirements when dependency versions or platform packages change.
