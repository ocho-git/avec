// A smaller copy of the simulator's stream, for people watching from elsewhere.
//
// Reads serve-sim's stream on stdin (chunks: a 4-byte length, a tag, the payload; tag 1 the decoder's
// description, 2 a whole picture, 3 a picture that builds on earlier ones, 4 a JPEG we ignore), decodes it,
// and writes the same kind of stream to stdout at another size and rate. Hardware does both halves.
//
//   rescale <width> <height> <pictures a second> <bits a second>
//
// SIGUSR1 asks for a whole picture next, so someone who just joined or fell behind can start at once.
// Nothing here listens on a port or runs anything: bytes in, bytes out.
import CoreMedia
import CoreVideo
import Foundation
import VideoToolbox

let arguments = CommandLine.arguments.dropFirst().compactMap { Int32($0) }
guard arguments.count == 4, arguments.allSatisfy({ $0 > 0 }) else {
    FileHandle.standardError.write(Data("usage: rescale <width> <height> <fps> <bitrate>\n".utf8))
    exit(2)
}
let (outWidth, outHeight, outRate, outBits) = (arguments[0], arguments[1], arguments[2], arguments[3])

/// Everything below runs on this one queue, so pictures stay in order.
let work = DispatchQueue(label: "rescale")
let out = FileHandle.standardOutput

func emit(_ tag: UInt8, _ payload: Data) {
    var chunk = Data(capacity: payload.count + 5)
    withUnsafeBytes(of: UInt32(payload.count + 1).bigEndian) { chunk.append(contentsOf: $0) }
    chunk.append(tag)
    chunk.append(payload)
    do { try out.write(contentsOf: chunk) } catch { exit(0) } // Whoever was reading has gone.
}

// MARK: - Encoding

var encoder: VTCompressionSession?
var described = false
var wantWhole = true
var pictures: Int64 = 0

func makeEncoder() {
    var session: VTCompressionSession?
    func create(_ spec: CFDictionary?) -> OSStatus {
        VTCompressionSessionCreate(
            allocator: nil, width: outWidth, height: outHeight, codecType: kCMVideoCodecType_H264,
            encoderSpecification: spec, imageBufferAttributes: nil, compressedDataAllocator: nil,
            outputCallback: nil, refcon: nil, compressionSessionOut: &session)
    }
    // Low-latency rate control: one picture in, one out, nothing held back.
    if create([kVTVideoEncoderSpecification_EnableLowLatencyRateControl: kCFBooleanTrue!] as CFDictionary) != noErr || session == nil {
        session = nil
        _ = create(nil)
    }
    guard let session else {
        FileHandle.standardError.write(Data("rescale: no encoder\n".utf8))
        exit(1)
    }
    let properties: [(CFString, Any)] = [
        (kVTCompressionPropertyKey_RealTime, kCFBooleanTrue!),
        (kVTCompressionPropertyKey_ProfileLevel, kVTProfileLevel_H264_High_AutoLevel),
        (kVTCompressionPropertyKey_AllowFrameReordering, kCFBooleanFalse!),
        (kVTCompressionPropertyKey_AverageBitRate, NSNumber(value: outBits)),
        (kVTCompressionPropertyKey_ExpectedFrameRate, NSNumber(value: outRate)),
        (kVTCompressionPropertyKey_MaxKeyFrameInterval, NSNumber(value: outRate * 5)),
    ]
    for (key, value) in properties { VTSessionSetProperty(session, key: key, value: value as CFTypeRef) }
    VTCompressionSessionPrepareToEncodeFrames(session)
    encoder = session
    described = false
}

func description(of format: CMFormatDescription) -> Data? {
    var sets: [Data] = []
    for index in 0..<2 {
        var pointer: UnsafePointer<UInt8>?
        var size = 0
        guard CMVideoFormatDescriptionGetH264ParameterSetAtIndex(
            format, parameterSetIndex: index, parameterSetPointerOut: &pointer, parameterSetSizeOut: &size,
            parameterSetCountOut: nil, nalUnitHeaderLengthOut: nil) == noErr, let pointer, size >= 4 else { return nil }
        sets.append(Data(bytes: pointer, count: size))
    }
    let (sps, pps) = (sets[0], sets[1])
    var blob = Data([0x01, sps[1], sps[2], sps[3], 0xFF, 0xE1, UInt8(sps.count >> 8), UInt8(sps.count & 0xFF)])
    blob.append(sps)
    blob.append(contentsOf: [0x01, UInt8(pps.count >> 8), UInt8(pps.count & 0xFF)])
    blob.append(pps)
    return blob
}

func encode(_ picture: CVPixelBuffer) {
    if encoder == nil { makeEncoder() }
    guard let encoder else { return }
    pictures += 1
    let whole = wantWhole
    wantWhole = false
    let options = whole ? [kVTEncodeFrameOptionKey_ForceKeyFrame: kCFBooleanTrue!] as CFDictionary : nil
    VTCompressionSessionEncodeFrame(
        encoder, imageBuffer: picture, presentationTimeStamp: CMTime(value: pictures, timescale: outRate),
        duration: .invalid, frameProperties: options, infoFlagsOut: nil
    ) { status, _, sample in
        guard status == noErr, let sample, let block = CMSampleBufferGetDataBuffer(sample) else { return }
        var length = 0
        var pointer: UnsafeMutablePointer<Int8>?
        guard CMBlockBufferGetDataPointer(block, atOffset: 0, lengthAtOffsetOut: nil, totalLengthOut: &length, dataPointerOut: &pointer) == noErr,
              let pointer else { return }
        let bytes = Data(bytes: pointer, count: length)
        var key = true
        if let list = CMSampleBufferGetSampleAttachmentsArray(sample, createIfNecessary: false) as? [[CFString: Any]],
           let first = list.first, first[kCMSampleAttachmentKey_NotSync] as? Bool == true { key = false }
        work.async {
            if key, !described, let format = CMSampleBufferGetFormatDescription(sample), let blob = description(of: format) {
                described = true
                emit(1, blob)
            }
            // Until the description is out there is nothing a viewer could do with a picture.
            if described { emit(key ? 2 : 3, bytes) }
        }
    }
}

// MARK: - Pacing

// The simulator draws up to 60 pictures a second; we pass on `outRate`. The last picture of a burst must
// still arrive, or the screen would stop one step short of where the app ended up, so a picture that came
// too soon waits and is sent when its turn comes unless a newer one replaced it.
let interval = 1.0 / Double(outRate)
var lastSent = 0.0
var waiting: CVPixelBuffer?
var flush: DispatchWorkItem?

func arrived(_ picture: CVPixelBuffer) {
    let now = ProcessInfo.processInfo.systemUptime
    if now - lastSent >= interval * 0.9 {
        flush?.cancel()
        waiting = nil
        lastSent = now
        encode(picture)
        return
    }
    waiting = picture
    guard flush == nil || flush!.isCancelled else { return }
    let item = DispatchWorkItem {
        flush = nil
        guard let picture = waiting else { return }
        waiting = nil
        lastSent = ProcessInfo.processInfo.systemUptime
        encode(picture)
    }
    flush = item
    work.asyncAfter(deadline: .now() + (lastSent + interval - now), execute: item)
}

// MARK: - Decoding

var decoder: VTDecompressionSession?
var format: CMVideoFormatDescription?

func configure(_ avcc: Data) {
    // avcC: 5 bytes of header, a count, then length-prefixed SPS; a count, then length-prefixed PPS.
    guard avcc.count > 8 else { return }
    let bytes = [UInt8](avcc)
    let spsLength = Int(bytes[6]) << 8 | Int(bytes[7])
    let ppsAt = 8 + spsLength + 1
    guard bytes.count >= ppsAt + 2 else { return }
    let ppsLength = Int(bytes[ppsAt]) << 8 | Int(bytes[ppsAt + 1])
    guard bytes.count >= ppsAt + 2 + ppsLength else { return }
    let sps = Array(bytes[8..<(8 + spsLength)])
    let pps = Array(bytes[(ppsAt + 2)..<(ppsAt + 2 + ppsLength)])
    var made: CMVideoFormatDescription?
    let status = sps.withUnsafeBufferPointer { s in
        pps.withUnsafeBufferPointer { p in
            CMVideoFormatDescriptionCreateFromH264ParameterSets(
                allocator: nil, parameterSetCount: 2, parameterSetPointers: [s.baseAddress!, p.baseAddress!],
                parameterSetSizes: [sps.count, pps.count], nalUnitHeaderLength: 4, formatDescriptionOut: &made)
        }
    }
    guard status == noErr, let made else { return }
    if let decoder { VTDecompressionSessionInvalidate(decoder) }
    decoder = nil
    format = made
    let wanted = [kCVPixelBufferPixelFormatTypeKey: kCVPixelFormatType_420YpCbCr8BiPlanarVideoRange] as CFDictionary
    var session: VTDecompressionSession?
    guard VTDecompressionSessionCreate(
        allocator: nil, formatDescription: made, decoderSpecification: nil, imageBufferAttributes: wanted,
        outputCallback: nil, decompressionSessionOut: &session) == noErr, let session else { return }
    VTSessionSetProperty(session, key: kVTDecompressionPropertyKey_RealTime, value: kCFBooleanTrue)
    decoder = session
    wantWhole = true
}

func decode(_ nals: Data) {
    guard let decoder, let format else { return }
    var block: CMBlockBuffer?
    guard CMBlockBufferCreateWithMemoryBlock(
        allocator: nil, memoryBlock: nil, blockLength: nals.count, blockAllocator: nil, customBlockSource: nil,
        offsetToData: 0, dataLength: nals.count, flags: 0, blockBufferOut: &block) == noErr, let block else { return }
    guard nals.withUnsafeBytes({ CMBlockBufferReplaceDataBytes(with: $0.baseAddress!, blockBuffer: block, offsetIntoDestination: 0, dataLength: nals.count) }) == noErr else { return }
    var sample: CMSampleBuffer?
    var size = nals.count
    guard CMSampleBufferCreateReady(
        allocator: nil, dataBuffer: block, formatDescription: format, sampleCount: 1, sampleTimingEntryCount: 0,
        sampleTimingArray: nil, sampleSizeEntryCount: 1, sampleSizeArray: &size, sampleBufferOut: &sample) == noErr, let sample else { return }
    // No flags: the picture comes back before this call returns, so order is kept.
    VTDecompressionSessionDecodeFrame(decoder, sampleBuffer: sample, flags: [], infoFlagsOut: nil) { status, _, picture, _, _ in
        guard status == noErr, let picture else { return }
        arrived(picture)
    }
}

// MARK: - In

signal(SIGUSR1, SIG_IGN)
let asked = DispatchSource.makeSignalSource(signal: SIGUSR1, queue: work)
asked.setEventHandler { wantWhole = true }
asked.resume()
signal(SIGPIPE, SIG_IGN)

Thread.detachNewThread {
    let input = FileHandle.standardInput
    var held = Data()
    while true {
        let more = input.availableData
        if more.isEmpty { exit(0) } // The stream ended.
        held.append(more)
        while held.count >= 4 {
            let length = Int(held[held.startIndex]) << 24 | Int(held[held.startIndex + 1]) << 16 | Int(held[held.startIndex + 2]) << 8 | Int(held[held.startIndex + 3])
            guard length >= 1, length <= 16_000_000 else { exit(1) }
            guard held.count >= 4 + length else { break }
            let tag = held[held.startIndex + 4]
            let payload = Data(held[(held.startIndex + 5)..<(held.startIndex + 4 + length)])
            held = Data(held[(held.startIndex + 4 + length)...])
            work.sync {
                switch tag {
                case 1: configure(payload)
                case 2, 3: decode(payload)
                default: break
                }
            }
        }
    }
}
dispatchMain()
