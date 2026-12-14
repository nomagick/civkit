//! chardetng, Firefox's character encoding detector, as a WebAssembly module with a plain C ABI
//! (no wasm-bindgen glue). Loaded by src/chardetng.ts.
use chardetng::EncodingDetector;

#[no_mangle]
pub extern "C" fn alloc(len: usize) -> *mut u8 {
    let mut buf = Vec::<u8>::with_capacity(len);
    let ptr = buf.as_mut_ptr();
    std::mem::forget(buf);
    ptr
}

/// # Safety
/// `ptr` and `len` must come from one `alloc()` call.
#[no_mangle]
pub unsafe extern "C" fn dealloc(ptr: *mut u8, len: usize) {
    drop(Vec::from_raw_parts(ptr, 0, len));
}

#[no_mangle]
pub extern "C" fn detector_new() -> *mut EncodingDetector {
    Box::into_raw(Box::new(EncodingDetector::new()))
}

/// # Safety
/// `detector` must come from `detector_new()` and not be used afterwards.
#[no_mangle]
pub unsafe extern "C" fn detector_free(detector: *mut EncodingDetector) {
    drop(Box::from_raw(detector));
}

/// Returns 1 when the bytes contained non-ASCII.
///
/// # Safety
/// `detector` must be live; `ptr..ptr+len` must be readable; nothing may be fed after `last`.
#[no_mangle]
pub unsafe extern "C" fn detector_feed(detector: *mut EncodingDetector, ptr: *const u8, len: usize, last: i32) -> i32 {
    (*detector).feed(std::slice::from_raw_parts(ptr, len), last != 0) as i32
}

/// The guess, packed as `name_ptr << 32 | name_len << 1 | likely_correct`; the name is a static WHATWG label.
///
/// # Safety
/// `detector` must be live.
#[no_mangle]
pub unsafe extern "C" fn detector_guess(detector: *mut EncodingDetector, allow_utf8: i32) -> u64 {
    let (encoding, likely_correct) = (*detector).guess_assess(None, allow_utf8 != 0);
    let name = encoding.name();
    (name.as_ptr() as u64) << 32 | (name.len() as u64) << 1 | likely_correct as u64
}
