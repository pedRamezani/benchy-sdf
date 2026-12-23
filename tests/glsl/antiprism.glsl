#define N 6

const float R = 1.0;  // circumradius of each ring
const float H = 1.0;  // height between the two rings
const float PI = 3.14159265358979323846;

vec3 bottomVertex(int i)
{
    float a = 2.0 * PI * float(i) / float(N);
    return vec3(R * cos(a), R * sin(a), 0.0);
}

vec3 topVertex(int i)
{
    float a = 2.0 * PI * (float(i) + 0.5) / float(N);
    return vec3(R * cos(a), R * sin(a), H);
}

float planeDistance(vec3 p, vec3 a, vec3 b, vec3 c)
{
    vec3 n = normalize(cross(b - a, c - a));
    vec3 center = vec3(0.0, 0.0, 0.5 * H);
    if (dot(n, center - a) > 0.0)
        n = -n;
    return dot(n, p - a);
}

float map(vec3 p)
{
    float d = -p.z;
    d = max(d, p.z - H);
    for (int i = 0; i < N; ++i)
    {
        int j = (i + 1) % N;
        vec3 b0 = bottomVertex(i);
        vec3 b1 = bottomVertex(j);
        vec3 t0 = topVertex(i);
        vec3 t1 = topVertex(j);
        d = max(d, planeDistance(p, b0, b1, t0));
        d = max(d, planeDistance(p, t0, b1, t1));
    }
    return d;
}
