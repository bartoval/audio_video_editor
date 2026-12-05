// What the mixer and JavaScript share in memory (ADR 016): the command records, the queue, the
// status and the taps. JavaScript reads the layout from the module's exports and checks
// ABI_VERSION when it starts the mixer; a change here bumps it (src/lib/audio/mixer/module.js).
#pragma once

#include <stdint.h>

namespace mixer {

constexpr int32_t ABI_VERSION = 10;

constexpr int BLOCK = 128;
constexpr int MAX_VOICES = 1024;
constexpr int32_t MAX_CHANNELS = 8;  // a source's; more than two are down-mixed (Web Audio's rules)
constexpr int MAX_BANDS = 8;
constexpr int MAX_SECTIONS = MAX_BANDS * 4;  // a 48 dB cut is four filters
constexpr uint32_t QUEUE_RECORDS = 4096;
constexpr uint32_t VOICE_TAP_FRAMES = 1u << 13;
constexpr uint32_t MASTER_TAP_FRAMES = 1u << 15;
constexpr uint32_t MASTER_TAP_BLOCKS = MASTER_TAP_FRAMES / BLOCK;
constexpr int32_t MAX_SOURCES = 4096;  // files read through rings
constexpr int32_t MAX_RINGS = 4096;
constexpr int MAX_BUSES = 64;         // Master (bus 0) included (ADR 028)
constexpr int MAX_BUS_INSERTS = 8;    // effects on a bus
constexpr int MAX_SENDS = 8;          // sends of a voice or a bus

// Record types. A group of records ends with COMMIT and applies at once; its frame (the
// COMMIT's) is the timeline frame to apply it at while playing, -1 for the next block
enum RecordType : uint32_t {
  COMMIT = 1,         // v0: the group's sequence number
  PLAN = 2,           // v0: address of staged records, v1: their count (applied in this group)
  EDGE = 3,           // v0: edge fade, seconds
  SOURCE = 4,         // index: a source read through rings; v0: its channels (0: gone), v1: its frames
  POOL = 5,           // rings added to the pool: v0: address of their samples, v1: how many,
                      // v2: samples of each (the same for every ring)
  PARAMS = 6,         // frames: v0: primed before a play starts, v1: how far ahead rings are assigned,
                      // v2: kept behind the playhead in a sliding ring
  VOICE_SOURCE = 10,  // v0: address (a source in memory), v1: its channels (1 to 8), v2: its frames,
                      // v3: source index + 1 when it is read through rings (0: in memory),
                      // v4: 1 when its audio will not come (missing, unreadable): a play does
                      // not wait for it, v5: 1 when its audio is there
  VOICE_PLACE = 11,   // v0: timeline start s, v1: first frame in its audio, v2: frames it plays,
                      // v3: duration s (its fades), v4: 1 muted, v5: its place in the sum (clip-id rank)
  VOICE_MIX = 12,     // v0: gain, v1: pan
  VOICE_FADES = 13,   // v0: fade in s, v1: its curve, v2: fade out s, v3: its curve
  VOICE_EQ = 14,      // v0: bands that follow (VOICE_BAND records); 0: no EQ
  VOICE_BAND = 15,    // v0..v5: type, frequency, gain, q, slope, on
  VOICE_LISTEN = 16,  // v0: 1 to hear one band alone, v1: its frequency, v2: its q
  VOICE_REMOVE = 17,
  TAP = 18,           // index: the voice whose post-EQ signal goes to the voice tap, -1: none;
                      // v0: 1 when index is a bus instead (its signal after its effects)
  PLAY = 20,          // frame: timeline frame to play from, v0: frames to wait for its audio,
                      // v1: an id for this play, given back with each of its blocks
  PAUSE = 21,         // frame: timeline frame to stand at
  AUDITION_PLAY = 22, // index: the voice, frame: frames into it, v0: frames to wait for its audio,
                      // v1: another voice + 1 played with it in sync (a compared clip's), 0: none
  AUDITION_STOP = 23,
  LOOP = 24,          // v0: 1 on; frame: its first timeline frame, v1: its end (exclusive)
  METER = 25,         // index: 0 the master's loudness meter, 1 the tapped voice's, -1 both:
                      // it starts again (each also starts again when a play or an audition does)
  METER_END = 26,     // v0: the context frame both meters stop at (they measure the frames
                      // before it, within a block too), -1: never
  // A voice's dynamics (ADR 024). v0 0 switches a slot off and leaves its other values as they
  // were (its fade-out runs with them); a slot switching on or off, or the compressor moving,
  // crossfades over 10 ms while the voice is heard
  VOICE_GATE = 27,        // v0: 1 on, v1: threshold dB, v2: depth dB, v3: attack ms, v4: hold ms,
                          // v5: release ms
  VOICE_COMPRESSOR = 28,  // v0: 1 on after the EQ, 2 on before it; v1: threshold dB, v2: ratio,
                          // v3: knee dB, v4: attack ms, v5: release ms
  VOICE_MAKEUP = 29,      // v0: the compressor's makeup, dB (ramped over 5 ms)
  VOICE_DEESSER = 30,     // v0: 1 on, v1: frequency Hz, v2: amount dB (0: off)
  // A compared clip's two voices (ADR 017 §3), after their chain and before their pan, ramped
  // over 20 ms while heard: v0: 1 heard, 0 not (an equal-power fade), v1: its match, dB (0 or less)
  VOICE_LEVEL = 31,
  // A voice's automation (ADR 027): v0: the address of its lanes, v1: how many (0: none). The
  // engine writes them and keeps them until a later group replaces them; the mixer only reads.
  // Each lane: param, points, min, max, then [file frame, offset] for each point, all doubles.
  VOICE_LANES = 32,
  // Buses (ADR 028). Bus 0 is Master: it goes to the speakers, and is there from the start. A
  // voice goes to Master until told otherwise. Changes to a bus that sounds are ramped: gain, pan
  // and send levels over 5 ms; mute, heard, its output, an effect switched and its removal
  // crossfade over 10 ms.
  BUS_PLACE = 33,   // index: the bus; v0: its output + 1 (0: the speakers, Master's), v1: its rank
                    // in the processing order (each after those going into it, Master last),
                    // v2: 1 heard; 0 when a solo leaves it out: it sends nothing anywhere, its
                    // pre-fader sends included, and is skipped
  BUS_MIX = 34,     // v0: gain, linear; v1: pan, a balance on stereo; v2: 1 muted (its output
                    // and post-fader sends silent, its pre-fader sends playing)
  BUS_CHAIN = 35,   // its effects, in order: v0: address of their doubles, v1: how many, read at
                    // once. Each: slot (0-7, its state kept while the slot is there), type
                    // (InsertType), on, n, then n values: gate threshold, depth, attack, hold,
                    // release; compressor threshold, ratio, knee, attack, release, makeup;
                    // de-esser frequency, amount; limiter (Master's, last) gain, ceiling, release;
                    // EQ type, frequency, gain, q, slope for each band that is on
  BUS_SEND = 36,    // v0: the send's slot (0-7), v1: the bus it goes to + 1 (0: none), v2: gain,
                    // dB; v3: 1 before the fader
  BUS_REMOVE = 37,  // fades out over 10 ms, then is gone
  VOICE_ROUTE = 38, // v0: the bus the voice goes to
  VOICE_SEND = 39   // v0: the send's slot (0-7), v1: the bus it goes to + 1 (0: none), v2: gain,
                    // dB; taken after the voice's chain and pan
};

enum InsertType : int32_t {
  INSERT_NONE = 0,
  INSERT_EQ = 1,
  INSERT_GATE = 2,
  INSERT_COMPRESSOR = 3,
  INSERT_DEESSER = 4,
  INSERT_LIMITER = 5
};

// What a lane moves, in project/automation.js's order (AUTOMATION_PARAMS)
enum AutomationParam : int32_t {
  AUTO_GAIN = 0,             // dB: the clip's gain times 10^(offset/20), each frame
  AUTO_PAN = 1,              // added, each frame
  AUTO_EQ_ON = 2,            // switches: 0 or 1, a 30 ms crossfade at each step
  AUTO_GATE_ON = 3,
  AUTO_COMPRESSOR_ON = 4,
  AUTO_DEESSER_ON = 5,
  AUTO_GATE_THRESHOLD = 6,   // added, held through each 16 frames
  AUTO_GATE_DEPTH = 7,
  AUTO_GATE_ATTACK = 8,
  AUTO_GATE_HOLD = 9,
  AUTO_GATE_RELEASE = 10,
  AUTO_COMPRESSOR_THRESHOLD = 11,
  AUTO_COMPRESSOR_RATIO = 12,
  AUTO_COMPRESSOR_ATTACK = 13,
  AUTO_COMPRESSOR_RELEASE = 14,
  AUTO_COMPRESSOR_KNEE = 15,
  AUTO_COMPRESSOR_MAKEUP = 16,  // added, each frame
  AUTO_DEESSER_FREQUENCY = 17,  // octaves: times 2^offset, held
  AUTO_DEESSER_AMOUNT = 18,
  AUTO_PARAMS = 19
};

struct Record {
  uint32_t type;
  int32_t index;
  int64_t frame;
  double v[6];
};
static_assert(sizeof(Record) == 64, "a record is 64 bytes");

// Single producer (the main thread) and single consumer (the mixer): `written` counts records
// published, `read` records consumed; both only grow (modulo 2^32)
struct Queue {
  uint32_t written;
  uint32_t read;
  uint32_t reserved[14];
  Record records[QUEUE_RECORDS];
};

enum Transport : int32_t { STOPPED = 0, WAITING = 1, PLAYING = 2, STOPPING = 3 };
// PRIMING: an audition waiting for its audio, as a play does
enum AuditionState : int32_t { IDLE = 0, AUDITIONING = 1, ENDED = 2, PRIMING = 3 };

// Published after every block. `sequence` is odd while the mixer writes it: a reader takes the
// values only between two equal, even readings of it
struct Status {
  int64_t timeline_frame;  // the next block's timeline frame
  int64_t context_frame;   // the context frame the next block plays at
  int64_t audition_frame;  // frames into the auditioned voice
  int32_t sequence;
  int32_t transport;
  int32_t audition;
  int32_t applied;         // sequence of the last group applied
  int32_t silenced;        // voices not there when this play started: their audio was not primed
  int32_t underruns;       // frames a voice played faded or silent because its audio was not there
  int32_t blocks;          // blocks processed
  int32_t sounding;        // timeline voices sounding or ringing
  int32_t starts;          // plays started
  int32_t rings;           // rings in the pool
  int32_t rings_free;
  int32_t rings_wanted;    // requests the pool could not serve at the last block
  int32_t latency;         // frames Master's limiter delays what plays (0 while it is off); the
                           // blocks' timeline frames in the master tap already count it
  int32_t reserved;
};

// One block of the master: where it was heard from. A loop's wrap inside it splits it: frames
// before `split` count from `timeline`, the others from `after`
struct BlockInfo {
  int64_t context;   // its context frame
  int64_t timeline;  // its first timeline frame, INT64_MIN while stopped
  int64_t after;
  int32_t split;     // BLOCK without a wrap
  int32_t play;      // the id of the play it belongs to (the PLAY record's)
};

// What the main thread reads back: the tapped voice after its EQ, and the master; frames
// interleaved, counts only grow
struct Taps {
  uint32_t voice_written;
  int32_t voice;
  uint32_t master_written;
  uint32_t reserved;
  BlockInfo block[MASTER_TAP_BLOCKS];  // each block of the master ring
  float voice_ring[2 * VOICE_TAP_FRAMES];
  float master_ring[2 * MASTER_TAP_FRAMES];
};

// A ring: a window on a source's frames, [first, end), filled by the reader (ADR 016, section 3).
// The mixer alone writes a request: `request` goes odd, the fields change, `request` goes to the
// next even value, the request's generation. The reader writes samples, then publishes in one
// store how many frames from `first` it has written, tagged with the generation it wrote them
// for: a count of another generation is not this window's.
// A window that fits the ring is filled once. A longer one slides forward: the mixer publishes
// `consumed`, the frames from `first` it no longer reads, and the reader never writes past
// consumed + frames.
struct RingHeader {
  int32_t request;   // seqlock and generation (even); only grows
  int32_t source;    // -1: the ring is free
  int64_t first;
  int64_t end;
  int64_t consumed;
  int64_t written;   // (generation & 0xFFFFFF) << 40 | frames written from `first`
  uint32_t data;     // address of its samples, interleaved in the source's channels
  int32_t frames;    // its frames at the source's channels: samples / channels, a power of two
  int32_t channels;
  int32_t reserved[3];
};
static_assert(sizeof(RingHeader) == 64, "a ring header is 64 bytes");

// The pool. `wake` changes, and its waiters are notified, when a request is made
struct Rings {
  int32_t count;
  int32_t samples;   // of each ring
  int32_t wake;
  int32_t reserved[13];
  RingHeader ring[MAX_RINGS];
};

// A loudness meter's readings (ITU-R BS.1770-5, EBU Tech 3341 and 3342; ADR 024). Loudness as
// energy: the mean square of the K-weighted channels added up with their weights (1 for left and
// right), which the page turns into LUFS as -0.691 + 10 log10; 0: nothing measured. Peaks are
// linear. `sequence` is odd while the mixer writes them.
struct MeterReading {
  int32_t sequence;
  int32_t reserved;
  int64_t frames;          // measured since it last started
  double momentary;        // the last 400 ms
  double short_term;       // the last 3 s
  double integrated;       // gated: blocks of 400 ms above -70 LUFS, then above that loudness - 10 LU
  double momentary_max;
  double short_term_max;
  double range_low;        // loudness range: the 10th and 95th percentiles of the short-term
  double range_high;       //   loudness above -70 LUFS, then above its mean - 20 LU; 0: none yet
  double true_peak;        // 4x oversampled through the standard's FIR
  double sample_peak;
};
static_assert(sizeof(MeterReading) == 88, "a meter reading is 88 bytes");

// The master's meter (what plays, always) and the tapped voice's (after its EQ, while tapped)
struct Meters {
  MeterReading master;
  MeterReading voice;
};

// The tapped voice's or bus's dynamics, block by block: the most each kind reduced (dB, 0 or
// more), and Master's limiter's, always; in a ring the page reads from where it last stopped
// (ADR 024, ADR 028)
constexpr uint32_t REDUCTION_BLOCKS = 256;
struct Reductions {
  uint32_t written;  // blocks written, ever
  uint32_t reserved;
  float blocks[REDUCTION_BLOCKS][4];  // gate, compressor, de-esser, Master's limiter
};

// Each bus's levels after its fader (ADR 028): the largest peak of each channel and the largest
// block RMS since the page last read them. Float bits in int32s, so that the page reads and
// clears each at once (Atomics.exchange) while the mixer raises it (a compare-and-swap loop:
// for floats of 0 or more, their bits order as the floats do)
struct BusLevels {
  int32_t peak_left[MAX_BUSES];
  int32_t peak_right[MAX_BUSES];
  int32_t rms[MAX_BUSES];
};

}  // namespace mixer
