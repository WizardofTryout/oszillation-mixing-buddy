import Foundation
import Speech
import AVFoundation

private func emitSpeechJSON(_ dict: [String: Any]) {
    if let data = try? JSONSerialization.data(withJSONObject: dict, options: []),
       let str = String(data: data, encoding: .utf8) {
        print(str)
        fflush(stdout)
    }
}

public class StudioSpeechEngine {
    private let audioEngine = AVAudioEngine()
    private var speechRecognizer: SFSpeechRecognizer?
    private var recognitionRequest: SFSpeechAudioBufferRecognitionRequest?
    private var recognitionTask: SFSpeechRecognitionTask?
    private var converter: AVAudioConverter?
    private var targetFormat: AVAudioFormat?
    private var combinedVocabulary: [String] = []
    private var currentTaskTranscript: String = ""
    private var isRunning = false
    private var hasInstalledTap = false
    private var isRequestAcceptingAudio = true
    private var activeTaskId: Int = 0
    private let lock = NSLock()

    public init(localeIdentifier: String = "de-DE") {
        let loc = Locale(identifier: localeIdentifier)
        self.speechRecognizer = SFSpeechRecognizer(locale: loc) ?? SFSpeechRecognizer(locale: Locale(identifier: "de-DE")) ?? SFSpeechRecognizer()
    }

    public func start(vocabulary: [String] = []) {
        lock.lock()
        guard !isRunning else {
            lock.unlock()
            return
        }
        lock.unlock()

        guard let recognizer = speechRecognizer else {
            emitSpeechJSON(["type": "error", "error": "Speech recognizer could not be initialized for locale"])
            exit(1)
        }

        SFSpeechRecognizer.requestAuthorization { [weak self] authStatus in
            guard let self = self else { return }
            switch authStatus {
            case .authorized:
                DispatchQueue.main.async {
                    self.startAudioRecognition(recognizer: recognizer, vocabulary: vocabulary)
                }
            case .denied:
                emitSpeechJSON(["type": "error", "error": "Speech recognition authorization denied by user"])
                exit(1)
            case .restricted:
                emitSpeechJSON(["type": "error", "error": "Speech recognition is restricted on this device"])
                exit(1)
            case .notDetermined:
                emitSpeechJSON(["type": "error", "error": "Speech recognition authorization not determined"])
                exit(1)
            @unknown default:
                emitSpeechJSON(["type": "error", "error": "Unknown authorization status"])
                exit(1)
            }
        }
    }

    private func cycleToNextRecognitionTask(recognizer: SFSpeechRecognizer, fromTaskId: Int) {
        lock.lock()
        guard isRunning && fromTaskId == self.activeTaskId else {
            lock.unlock()
            return
        }
        // Invalidate immediately so no other callback for fromTaskId can trigger cycling
        self.activeTaskId += 1

        let textToFinalize = self.currentTaskTranscript
        self.currentTaskTranscript = ""
        self.lock.unlock()

        // If words were spoken in this task, emit them as final before starting the next task
        if !textToFinalize.isEmpty {
            emitSpeechJSON([
                "type": "final",
                "transcript": textToFinalize,
                "isFinal": true
            ])
        }

        // Debounce slightly (150ms) before recreating task to avoid tight loop on silence
        DispatchQueue.main.asyncAfter(deadline: .now() + 0.15) { [weak self] in
            guard let self = self else { return }
            self.setupNewRecognitionTask(recognizer: recognizer)
        }
    }

    private func setupNewRecognitionTask(recognizer: SFSpeechRecognizer) {
        lock.lock()
        guard isRunning else {
            lock.unlock()
            return
        }
        self.activeTaskId += 1
        let thisTaskId = self.activeTaskId
        self.isRequestAcceptingAudio = false
        let oldReq = self.recognitionRequest
        let oldTask = self.recognitionTask
        lock.unlock()

        oldReq?.endAudio()
        oldTask?.finish()

        let request = SFSpeechAudioBufferRecognitionRequest()
        request.shouldReportPartialResults = true
        request.taskHint = .dictation

        // Prioritize Apple Silicon Neural Engine (macOS On-Device Recognition)
        if recognizer.supportsOnDeviceRecognition {
            request.requiresOnDeviceRecognition = true
        }

        request.contextualStrings = self.combinedVocabulary

        self.lock.lock()
        guard self.isRunning && thisTaskId == self.activeTaskId else {
            self.lock.unlock()
            return
        }
        self.recognitionRequest = request
        self.isRequestAcceptingAudio = true
        self.lock.unlock()

        // Start recognition task
        self.recognitionTask = recognizer.recognitionTask(with: request) { [weak self] (result, error) in
            guard let self = self else { return }

            if let res = result {
                self.lock.lock()
                guard self.isRunning && thisTaskId == self.activeTaskId else {
                    self.lock.unlock()
                    return
                }
                let text = res.bestTranscription.formattedString.trimmingCharacters(in: .whitespacesAndNewlines)
                self.currentTaskTranscript = text
                self.lock.unlock()

                emitSpeechJSON([
                    "type": "partial",
                    "transcript": text,
                    "isFinal": false
                ])

                if res.isFinal {
                    self.cycleToNextRecognitionTask(recognizer: recognizer, fromTaskId: thisTaskId)
                    return
                }
            }

            if let _ = error {
                self.cycleToNextRecognitionTask(recognizer: recognizer, fromTaskId: thisTaskId)
            }
        }
    }

    private func startAudioRecognition(recognizer: SFSpeechRecognizer, vocabulary: [String]) {
        // Sprint 8.2: SpeechVocabularyProvider - Inject studio mixing baseline & session tracks
        let baselineStudioVocabulary: [String] = [
            "Fader", "Lautstärke", "Pan", "Panorama", "Mute", "Solo", "Bypass",
            "dB", "Dezibel", "Hz", "Hertz", "kHz", "Kilohertz",
            "EQ", "Equalizer", "Kompressor", "Compressor", "Limiter", "Gate",
            "Threshold", "Ratio", "Attack", "Release", "Gain", "Makeup", "Knee",
            "Low Cut", "High Cut", "Low Shelf", "High Shelf", "Bell", "Q-Faktor",
            "Mitten", "Bässe", "Höhen", "Präsenz", "Subbass", "Air Band",
            "ChromaVerb", "Reverb", "Hall", "Delay", "Echo", "Decay", "Predelay",
            "Sidechain", "Bus", "Send", "Aux", "Stereo Out", "Master",
            "Absenken", "Anheben", "Senke", "Hebe", "Cut", "Boost", "Räume auf",
            "Spur", "Kanal", "Plugin", "Slot", "Insert", "Track"
        ]

        var vocabList = baselineStudioVocabulary
        for term in vocabulary {
            let trimmed = term.trimmingCharacters(in: .whitespacesAndNewlines)
            if !trimmed.isEmpty && !vocabList.contains(trimmed) {
                vocabList.append(trimmed)
            }
        }
        self.combinedVocabulary = vocabList

        let inputNode = audioEngine.inputNode
        let inputFormat = inputNode.outputFormat(forBus: 0)

        guard inputFormat.sampleRate > 0 && inputFormat.channelCount > 0 else {
            emitSpeechJSON(["type": "error", "error": "No audio input available or invalid hardware sample rate"])
            exit(1)
        }

        // Studio Interface Resampling: standard Speech 16kHz Float32 mono format
        guard let targetFmt = AVAudioFormat(commonFormat: .pcmFormatFloat32, sampleRate: 16000.0, channels: 1, interleaved: false) else {
            emitSpeechJSON(["type": "error", "error": "Failed to create 16kHz target audio format"])
            exit(1)
        }
        self.targetFormat = targetFmt

        let needsResampling = (inputFormat.sampleRate != 16000.0 || inputFormat.channelCount != 1)
        if needsResampling {
            guard let conv = AVAudioConverter(from: inputFormat, to: targetFmt) else {
                emitSpeechJSON(["type": "error", "error": "Failed to create audio converter for \(inputFormat.sampleRate)Hz -> 16000Hz"])
                exit(1)
            }
            self.converter = conv
        }

        // Tap microphone input stream
        inputNode.installTap(onBus: 0, bufferSize: 1024, format: inputFormat) { [weak self] (buffer, when) in
            guard let self = self else { return }
            self.lock.lock()
            let isAccepting = self.isRequestAcceptingAudio
            let currentReq = self.recognitionRequest
            self.lock.unlock()
            guard isAccepting, let req = currentReq else { return }

            if let conv = self.converter, let tgtFmt = self.targetFormat {
                let ratio = 16000.0 / buffer.format.sampleRate
                let capacity = AVAudioFrameCount(Double(buffer.frameLength) * ratio) + 256
                if let convertedBuffer = AVAudioPCMBuffer(pcmFormat: tgtFmt, frameCapacity: capacity) {
                    var error: NSError?
                    var haveData = true
                    let status = conv.convert(to: convertedBuffer, error: &error) { inNumPackets, outStatus in
                        if haveData {
                            haveData = false
                            outStatus.pointee = .haveData
                            return buffer
                        } else {
                            outStatus.pointee = .noDataNow
                            return nil
                        }
                    }
                    if status != .error && convertedBuffer.frameLength > 0 {
                        req.append(convertedBuffer)
                    }
                }
            } else {
                req.append(buffer)
            }
        }
        self.hasInstalledTap = true

        do {
            audioEngine.prepare()
            try audioEngine.start()
        } catch {
            emitSpeechJSON(["type": "error", "error": "Failed to start AVAudioEngine: \(error.localizedDescription)"])
            exit(1)
        }

        self.lock.lock()
        self.isRunning = true
        self.lock.unlock()

        emitSpeechJSON(["type": "status", "status": "listening", "onDevice": recognizer.supportsOnDeviceRecognition])

        // Initial recognition task
        setupNewRecognitionTask(recognizer: recognizer)

        // Start stdin reader thread for "stop" commands or pipe closure
        DispatchQueue.global(qos: .userInitiated).async { [weak self] in
            while let line = readLine() {
                let trimmed = line.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
                if trimmed == "stop" || trimmed == "exit" || trimmed == "q" {
                    self?.stop()
                    return
                }
            }
            // EOF reached on stdin
            Thread.sleep(forTimeInterval: 0.1)
            self?.stop()
        }

        // Failsafe auto-stop timer after 600 seconds (10 minutes) of continuous studio session
        DispatchQueue.global(qos: .background).asyncAfter(deadline: .now() + 600.0) { [weak self] in
            self?.stop()
        }
    }

    public func stop() {
        lock.lock()
        guard isRunning else {
            lock.unlock()
            exit(0)
        }
        isRunning = false
        activeTaskId += 1
        isRequestAcceptingAudio = false
        let req = self.recognitionRequest
        let task = self.recognitionTask
        let lastText = self.currentTaskTranscript
        self.currentTaskTranscript = ""
        lock.unlock()

        if audioEngine.isRunning {
            audioEngine.stop()
        }
        if hasInstalledTap {
            audioEngine.inputNode.removeTap(onBus: 0)
            hasInstalledTap = false
        }

        req?.endAudio()
        task?.finish()

        if !lastText.isEmpty {
            emitSpeechJSON([
                "type": "final",
                "transcript": lastText,
                "isFinal": true
            ])
        }

        emitSpeechJSON(["type": "stopped"])
        exit(0)
    }
}

public func runStudioSpeechRecognition(vocabulary: [String], locale: String) {
    let engine = StudioSpeechEngine(localeIdentifier: locale)
    engine.start(vocabulary: vocabulary)
    RunLoop.main.run()
}
