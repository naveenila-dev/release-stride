// Rebuild the edited screenshot walkthrough on macOS using the existing voiceover.
// swift -module-cache-path /tmp/release-stride-swift-cache scripts/render-demo.swift
import Foundation
import AppKit
import AVFoundation

do {
struct Caption: Decodable { let start: Double; let end: Double; let text: String }
struct Script: Decodable { let duration: Double; let captions: [Caption] }
struct Scene: Decodable { let start: Double; let end: Double; let image: String?; let title: String; let summary: String }
let root = URL(fileURLWithPath: FileManager.default.currentDirectoryPath)
let directory = root.appendingPathComponent("docs/demos")
let script = try JSONDecoder().decode(Script.self, from: Data(contentsOf: directory.appendingPathComponent("walkthrough-script.json")))
let scenes = try JSONDecoder().decode([Scene].self, from: Data(contentsOf: directory.appendingPathComponent("walkthrough-scenes.json")))
let output = CommandLine.arguments.count > 1 ? URL(fileURLWithPath: CommandLine.arguments[1]) : directory.appendingPathComponent("release-stride-walkthrough.mp4")
guard !FileManager.default.fileExists(atPath: output.path) else { fatalError("Output already exists; choose a new output path.") }
let temporary = FileManager.default.temporaryDirectory.appendingPathComponent("release-stride-\(UUID().uuidString).mp4")
defer { try? FileManager.default.removeItem(at: temporary) }
let width = 1920, height = 1440, footer = 235, fps = 12
let writer = try AVAssetWriter(outputURL: temporary, fileType: .mp4)
let input = AVAssetWriterInput(mediaType: .video, outputSettings: [AVVideoCodecKey: AVVideoCodecType.h264, AVVideoWidthKey: width, AVVideoHeightKey: height, AVVideoCompressionPropertiesKey: [AVVideoAverageBitRateKey: 2_400_000, AVVideoMaxKeyFrameIntervalKey: fps * 5]])
let adaptor = AVAssetWriterInputPixelBufferAdaptor(assetWriterInput: input, sourcePixelBufferAttributes: [kCVPixelBufferPixelFormatTypeKey as String: kCVPixelFormatType_32ARGB, kCVPixelBufferWidthKey as String: width, kCVPixelBufferHeightKey as String: height, kCVPixelBufferCGImageCompatibilityKey as String: true, kCVPixelBufferCGBitmapContextCompatibilityKey as String: true])
writer.add(input)
guard writer.startWriting() else { throw writer.error! }
writer.startSession(atSourceTime: .zero)
let images = try Dictionary(uniqueKeysWithValues: Set(scenes.compactMap(\.image)).map { name -> (String, NSImage) in
    guard let image = NSImage(contentsOf: directory.appendingPathComponent(name)) else { throw NSError(domain: "Missing screenshot: \(name)", code: 1) }
    return (name, image)
})
func text(_ value: String, x: CGFloat, y: CGFloat, width: CGFloat, height: CGFloat, size: CGFloat, color: NSColor = .white, weight: NSFont.Weight = .regular) {
    let paragraph = NSMutableParagraphStyle(); paragraph.lineBreakMode = .byWordWrapping
    (value as NSString).draw(in: NSRect(x: x, y: y, width: width, height: height), withAttributes: [.font: NSFont.systemFont(ofSize: size, weight: weight), .foregroundColor: color, .paragraphStyle: paragraph])
}
func frame(scene: Scene, caption: String) throws -> CVPixelBuffer {
    var buffer: CVPixelBuffer?
    guard CVPixelBufferPoolCreatePixelBuffer(nil, adaptor.pixelBufferPool!, &buffer) == kCVReturnSuccess, let buffer else { throw NSError(domain: "Pixel buffer allocation", code: 1) }
    CVPixelBufferLockBaseAddress(buffer, []); defer { CVPixelBufferUnlockBaseAddress(buffer, []) }
    let context = CGContext(data: CVPixelBufferGetBaseAddress(buffer), width: width, height: height, bitsPerComponent: 8, bytesPerRow: CVPixelBufferGetBytesPerRow(buffer), space: CGColorSpaceCreateDeviceRGB(), bitmapInfo: CGImageAlphaInfo.noneSkipFirst.rawValue)!
    NSGraphicsContext.saveGraphicsState(); defer { NSGraphicsContext.restoreGraphicsState() }
    NSGraphicsContext.current = NSGraphicsContext(cgContext: context, flipped: false)
    NSColor(calibratedRed: 0.06, green: 0.10, blue: 0.18, alpha: 1).setFill()
    NSRect(x: 0, y: 0, width: width, height: height).fill()
    if let name = scene.image, let image = images[name] {
        let scale = min(CGFloat(width) / image.size.width, CGFloat(height - footer) / image.size.height)
        let w = image.size.width * scale, h = image.size.height * scale
        image.draw(in: NSRect(x: (CGFloat(width) - w) / 2, y: CGFloat(footer) + (CGFloat(height - footer) - h) / 2, width: w, height: h))
    } else {
        text("ReleaseStride", x: 140, y: 1160, width: 1640, height: 110, size: 76, weight: .bold)
        text("Choose which changes move into your next release.", x: 140, y: 1040, width: 1640, height: 85, size: 40)
        text("TRY THE LOCAL DEMO", x: 140, y: 900, width: 1640, height: 50, size: 26, color: .systemTeal, weight: .semibold)
        text("npm ci\nnpm run dev", x: 140, y: 710, width: 1640, height: 160, size: 52, weight: .medium)
        text("Open http://localhost:5173", x: 140, y: 620, width: 1640, height: 65, size: 34)
        text("github.com/naveenila-dev/release-stride", x: 140, y: 470, width: 1640, height: 60, size: 34)
        text("Docs: docs/demo-guide.md · docs/first-release.md · docs/aws-deployment.md", x: 140, y: 350, width: 1640, height: 85, size: 28)
    }
    text("LOCAL DEMO · SIMULATED GITHUB / AWS · AI-GENERATED VOICE", x: 54, y: 185, width: 1812, height: 30, size: 19, color: NSColor(calibratedRed: 0.53, green: 0.78, blue: 1, alpha: 1), weight: .semibold)
    text(scene.title, x: 54, y: 133, width: 1812, height: 45, size: 32, weight: .bold)
    text(caption.isEmpty ? scene.summary : caption, x: 54, y: 20, width: 1812, height: 100, size: 28)
    return buffer
}
var lastKey = "", lastBuffer: CVPixelBuffer?
for number in 0..<Int(script.duration * Double(fps)) {
    let time = Double(number) / Double(fps)
    guard let index = scenes.firstIndex(where: { $0.start <= time && time < $0.end }) else { fatalError("Uncovered scene time: \(time)") }
    let caption = script.captions.first(where: { $0.start <= time && time < $0.end })?.text ?? ""
    let key = "\(index):\(caption)"
    if key != lastKey { lastBuffer = try frame(scene: scenes[index], caption: caption); lastKey = key }
    while !input.isReadyForMoreMediaData { if writer.status == .failed { throw writer.error! }; Thread.sleep(forTimeInterval: 0.002) }
    guard adaptor.append(lastBuffer!, withPresentationTime: CMTime(value: Int64(number), timescale: Int32(fps))) else { throw writer.error! }
}
writer.endSession(atSourceTime: CMTime(seconds: script.duration, preferredTimescale: 600))
input.markAsFinished()
await writer.finishWriting()
if writer.status == .failed { throw writer.error! }
let composition = AVMutableComposition()
let video = AVURLAsset(url: temporary)
let voice = AVURLAsset(url: directory.appendingPathComponent("release-stride-walkthrough-voice.m4a"))
let videoTrack = try await video.loadTracks(withMediaType: .video).first!
let audioTrack = try await voice.loadTracks(withMediaType: .audio).first!
let range = CMTimeRange(start: .zero, duration: CMTime(seconds: script.duration, preferredTimescale: 600))
try composition.addMutableTrack(withMediaType: .video, preferredTrackID: kCMPersistentTrackID_Invalid)!.insertTimeRange(range, of: videoTrack, at: .zero)
try composition.addMutableTrack(withMediaType: .audio, preferredTrackID: kCMPersistentTrackID_Invalid)!.insertTimeRange(range, of: audioTrack, at: .zero)
let export = AVAssetExportSession(asset: composition, presetName: AVAssetExportPresetPassthrough)!
export.shouldOptimizeForNetworkUse = true
try await export.export(to: output, as: .mp4)
let result = AVURLAsset(url: output)
print("Exported \(output.path), \(try await result.load(.duration).seconds) seconds")

} catch {
    fputs("Demo render failed: \(error)\n", stderr)
    exit(1)
}
