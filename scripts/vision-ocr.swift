import CoreGraphics
import Foundation
import ImageIO
import Vision

struct VisionLine: Encodable {
  let text: String
  let confidence: Double
  let x: Double
  let y: Double
  let width: Double
  let height: Double
}

struct VisionResult: Encodable {
  let width: Int
  let height: Int
  let observations: [VisionLine]
}

func fail(_ message: String) -> Never {
  FileHandle.standardError.write(Data((message + "\n").utf8))
  exit(1)
}

guard CommandLine.arguments.count >= 2 else {
  fail("Usage: swift scripts/vision-ocr.swift <image-path>")
}

let imageUrl = URL(fileURLWithPath: CommandLine.arguments[1])
guard let source = CGImageSourceCreateWithURL(imageUrl as CFURL, nil),
      let image = CGImageSourceCreateImageAtIndex(source, 0, nil) else {
  fail("Could not load image at \(imageUrl.path)")
}

let request = VNRecognizeTextRequest()
request.recognitionLevel = .accurate
request.usesLanguageCorrection = false
request.recognitionLanguages = ["en-US"]

let handler = VNImageRequestHandler(cgImage: image, options: [:])
do {
  try handler.perform([request])
} catch {
  fail("Vision OCR failed: \(error.localizedDescription)")
}

let imageWidth = Double(image.width)
let imageHeight = Double(image.height)
let observations = (request.results ?? []).compactMap { observation -> VisionLine? in
  guard let candidate = observation.topCandidates(1).first else {
    return nil
  }

  let box = observation.boundingBox
  return VisionLine(
    text: candidate.string,
    confidence: Double(candidate.confidence),
    x: box.origin.x * imageWidth,
    y: (1.0 - box.origin.y - box.size.height) * imageHeight,
    width: box.size.width * imageWidth,
    height: box.size.height * imageHeight
  )
}

let result = VisionResult(width: image.width, height: image.height, observations: observations)
let encoder = JSONEncoder()
encoder.outputFormatting = [.withoutEscapingSlashes]
let data = try encoder.encode(result)
FileHandle.standardOutput.write(data)
FileHandle.standardOutput.write(Data("\n".utf8))
