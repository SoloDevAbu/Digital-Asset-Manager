// Each signed INT8 dot product or squared norm is bounded by 512 × 128².
// All intermediate integer sums are exact in i32 and in the sqlite-vec
// reference's float accumulator. Preserve its f32 *distance* rounding
// before SQLite subtracts from one, even for tied / threshold scores.
pub(super) type Embedding = [u8; 512];

pub(super) struct Cosine<'a> {
    query: &'a Embedding,
    norm: f64,
}
impl<'a> Cosine<'a> {
    pub(super) fn new(query: &'a Embedding) -> Self {
        Self {
            query,
            norm: (scalar(query, query).1 as f64).sqrt(),
        }
    }
    pub(super) fn score(&self, bytes: &Embedding) -> f64 {
        let (dot, sum) = products(bytes, self.query);
        let distance = 1.0 - dot as f64 / ((sum as f64).sqrt() * self.norm);
        1.0 - distance as f32 as f64
    }
}

fn products(vector: &Embedding, query: &Embedding) -> (i32, i32) {
    #[cfg(target_arch = "x86_64")]
    if std::is_x86_feature_detected!("avx2") {
        // SAFETY: runtime detection guards the target feature. Inputs have
        // fixed width and the by-value conversions need no alignment.
        return unsafe { avx2(vector, query) };
    }
    scalar(vector, query)
}

fn scalar(vector: &Embedding, query: &Embedding) -> (i32, i32) {
    let mut dot = 0;
    let mut sum = 0;
    for i in 0..512 {
        let x = vector[i] as i8 as i32;
        dot += x * query[i] as i8 as i32;
        sum += x * x;
    }
    (dot, sum)
}

#[cfg(target_arch = "x86_64")]
#[target_feature(enable = "avx2")]
fn avx2(vector: &Embedding, query: &Embedding) -> (i32, i32) {
    use std::arch::x86_64::*;
    let mut dot = _mm256_setzero_si256();
    let mut sum = _mm256_setzero_si256();
    for (&v, &q) in vector
        .as_chunks::<16>()
        .0
        .iter()
        .zip(query.as_chunks::<16>().0)
    {
        let a = _mm256_cvtepi8_epi16(bytemuck::cast(v));
        let b = _mm256_cvtepi8_epi16(bytemuck::cast(q));
        dot = _mm256_add_epi32(dot, _mm256_madd_epi16(a, b));
        sum = _mm256_add_epi32(sum, _mm256_madd_epi16(a, a));
    }
    let reduce = |x| bytemuck::cast::<_, [i32; 8]>(x).into_iter().sum();
    (reduce(dot), reduce(sum))
}

#[test]
fn signed_products_match_scalar() {
    let ramp = std::array::from_fn(|i| i as u8);
    let mixed = std::array::from_fn(|i| (i * 73 + 17) as u8);
    for v in [[128; 512], [127; 512], [0; 512], ramp, mixed] {
        for q in [[128; 512], [127; 512], mixed] {
            assert_eq!(products(&v, &q), scalar(&v, &q));
        }
    }
}
