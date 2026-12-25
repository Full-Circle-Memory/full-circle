// octool: tiny helper the Full Circle daemon calls for things Node can't do alone.
//   octool pdftext <file> [maxChars]   plain text of a PDF (PDFKit)
//   octool thumb <image> <out.jpg> [px] downscaled JPEG of any image macOS can read (HEIC included)
//   octool transcribe <audio>          on-device speech to text (Speech, never the network). Exit 3 = not allowed or unsupported
//   octool caption <image>             on-device labels + any text in the image (Vision). Nothing leaves the Mac
import Foundation
import PDFKit
import AppKit
import Speech
import Vision

let args = CommandLine.arguments
func fail(_ m: String) -> Never { FileHandle.standardError.write((m + "\n").data(using: .utf8)!); exit(1) }
guard args.count >= 3 else { fail("usage: octool pdftext <file> | thumb <in> <out> [px] | transcribe <audio> | caption <image>") }

/** Spin the main run loop until `done` flips, so async framework callbacks can land. */
func wait(_ timeout: TimeInterval, _ done: () -> Bool) {
    let end = Date().addingTimeInterval(timeout)
    while !done() && Date() < end { RunLoop.main.run(until: Date().addingTimeInterval(0.05)) }
}

switch args[1] {
case "pdftext":
    guard let doc = PDFDocument(url: URL(fileURLWithPath: args[2])) else { fail("cannot open pdf") }
    let cap = args.count > 3 ? Int(args[3]) ?? 200_000 : 200_000
    var out = ""
    for i in 0..<doc.pageCount {
        if let s = doc.page(at: i)?.string { out += s + "\n" }
        if out.count > cap { break }
    }
    print(String(out.prefix(cap)))
case "thumb":
    guard args.count >= 4, let img = NSImage(contentsOf: URL(fileURLWithPath: args[2])) else { fail("cannot open image") }
    let px = args.count > 4 ? CGFloat(Double(args[4]) ?? 768) : 768
    let s = img.size; let k = min(1, px / max(s.width, s.height))
    let size = NSSize(width: max(1, s.width * k), height: max(1, s.height * k))
    guard let rep = NSBitmapImageRep(bitmapDataPlanes: nil, pixelsWide: Int(size.width), pixelsHigh: Int(size.height), bitsPerSample: 8, samplesPerPixel: 4, hasAlpha: true, isPlanar: false, colorSpaceName: .deviceRGB, bytesPerRow: 0, bitsPerPixel: 0) else { fail("bitmap") }
    NSGraphicsContext.saveGraphicsState()
    NSGraphicsContext.current = NSGraphicsContext(bitmapImageRep: rep)
    img.draw(in: NSRect(origin: .zero, size: size))
    NSGraphicsContext.restoreGraphicsState()
    guard let jpg = rep.representation(using: .jpeg, properties: [.compressionFactor: 0.8]) else { fail("encode") }
    try? jpg.write(to: URL(fileURLWithPath: args[3]))
case "transcribe":
    var auth = SFSpeechRecognizer.authorizationStatus()
    if auth == .notDetermined {
        var asked = false
        SFSpeechRecognizer.requestAuthorization { s in auth = s; asked = true }
        wait(60) { asked }
    }
    guard auth == .authorized else { FileHandle.standardError.write("speech recognition not allowed\n".data(using: .utf8)!); exit(3) }
    guard let rec = SFSpeechRecognizer(locale: Locale.current) ?? SFSpeechRecognizer(locale: Locale(identifier: "en-US")),
          rec.supportsOnDeviceRecognition else { FileHandle.standardError.write("no on-device speech model for this language\n".data(using: .utf8)!); exit(3) }
    let req = SFSpeechURLRecognitionRequest(url: URL(fileURLWithPath: args[2]))
    req.requiresOnDeviceRecognition = true // the audio never leaves this Mac
    req.shouldReportPartialResults = false
    var text: String? = nil; var err: Error? = nil; var finished = false
    let task = rec.recognitionTask(with: req) { r, e in
        if let r = r, r.isFinal { text = r.bestTranscription.formattedString; finished = true }
        if let e = e { err = e; finished = true }
    }
    wait(900) { finished }
    task.cancel()
    if let t = text, !t.isEmpty { print(t) }
    else if let e = err as NSError?, e.code == 1110 || e.code == 203 { print("(no speech)") } // no speech detected
    else if let e = err { fail("transcribe: \(e.localizedDescription)") }
    else { print("(no speech)") }
case "caption":
    let url = URL(fileURLWithPath: args[2])
    let classify = VNClassifyImageRequest()
    let ocr = VNRecognizeTextRequest(); ocr.recognitionLevel = .fast
    do { try VNImageRequestHandler(url: url).perform([classify, ocr]) } catch { fail("caption: \(error.localizedDescription)") }
    let labels = (classify.results ?? []).filter { $0.confidence > 0.35 }.prefix(6)
        .map { $0.identifier.replacingOccurrences(of: "_", with: " ") }
    let words = (ocr.results ?? []).compactMap { $0.topCandidates(1).first?.string }.joined(separator: " ")
    var parts: [String] = []
    if !labels.isEmpty { parts.append(labels.joined(separator: ", ")) }
    if !words.isEmpty { parts.append("text: \(String(words.prefix(160)))") }
    print(parts.joined(separator: " · "))
default: fail("unknown command")
}
