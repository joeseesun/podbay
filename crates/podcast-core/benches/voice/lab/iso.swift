import AVFoundation
import AudioToolbox

// 用法: iso <in.wav> <out.wav> [sound=0|1] [wet=100]   |  iso --params
let args = CommandLine.arguments
let desc = AudioComponentDescription(componentType: kAudioUnitType_Effect, componentSubType: 0x766f6973, componentManufacturer: kAudioUnitManufacturer_Apple, componentFlags: 0, componentFlagsMask: 0)
let unit = AVAudioUnitEffect(audioComponentDescription: desc)
if args.count >= 2 && args[1] == "--params" {
    for p in unit.auAudioUnit.parameterTree?.allParameters ?? [] {
        print(p.address, p.identifier, p.displayName, p.minValue, p.maxValue, p.value, p.valueStrings ?? [])
    }
    exit(0)
}
let input = try AVAudioFile(forReading: URL(fileURLWithPath: args[1]))
let fmt = input.processingFormat
let engine = AVAudioEngine()
let player = AVAudioPlayerNode()
engine.attach(player); engine.attach(unit)
engine.connect(player, to: unit, format: fmt)
engine.connect(unit, to: engine.mainMixerNode, format: fmt)
for p in unit.auAudioUnit.parameterTree?.allParameters ?? [] {
    if p.address == 1, args.count > 3 { p.value = AUValue(args[3])! }
    if p.address == 0, args.count > 4 { p.value = AUValue(args[4])! }
}
try engine.enableManualRenderingMode(.offline, format: fmt, maximumFrameCount: 4096)
try engine.start()
player.scheduleFile(input, at: nil)
player.play()
let out = try AVAudioFile(forWriting: URL(fileURLWithPath: args[2]), settings: [AVFormatIDKey: kAudioFormatLinearPCM, AVSampleRateKey: fmt.sampleRate, AVNumberOfChannelsKey: fmt.channelCount, AVLinearPCMBitDepthKey: 32, AVLinearPCMIsFloatKey: true])
let buf = AVAudioPCMBuffer(pcmFormat: engine.manualRenderingFormat, frameCapacity: 4096)!
let t0 = Date()
let latency = AVAudioFramePosition(unit.auAudioUnit.latency * fmt.sampleRate)
var skipped: AVAudioFramePosition = 0
var written: AVAudioFramePosition = 0
let total = input.length
while written < total {
    let status = try engine.renderOffline(4096, to: buf)
    guard status == .success else { break }
    var start: AVAudioFrameCount = 0
    if skipped < latency { let s = min(AVAudioFramePosition(buf.frameLength), latency - skipped); skipped += s; start = AVAudioFrameCount(s) }
    let n = min(AVAudioFramePosition(buf.frameLength - start), total - written)
    if n <= 0 { continue }
    let slice = AVAudioPCMBuffer(pcmFormat: buf.format, frameCapacity: AVAudioFrameCount(n))!
    slice.frameLength = AVAudioFrameCount(n)
    for c in 0..<Int(buf.format.channelCount) { memcpy(slice.floatChannelData![c], buf.floatChannelData![c] + Int(start), Int(n) * 4) }
    try out.write(from: slice)
    written += n
}
let dt = Date().timeIntervalSince(t0)
FileHandle.standardError.write("latency=\(latency) rt=\(String(format: "%.1f", Double(total)/fmt.sampleRate/dt))x\n".data(using: .utf8)!)
