"""Recompute the sign grids of packages/kernel/src/core/math/oracle/predicates.wolfram.json
in exact rational arithmetic (Python's fractions), without Wolfram, and
check them against the fixture: the same predicates and inputs as
predicates.wl, written again from their determinants.

    python3 scripts/wolfram-oracle/predicates.py

Prints one line per grid and exits non-zero on any difference.
"""
import json, re, sys
from fractions import Fraction as F
d=json.load(open(sys.argv[1] if len(sys.argv) > 1 else 'packages/kernel/src/core/math/oracle/predicates.wolfram.json'))
x=lambda v:F(v)  # the double a decimal literal parses to, exactly
u=F(1,2**53); n=64; half=32
sg=lambda v:'+' if v>0 else '-' if v<0 else '0'
def det3(m):
  return (m[0][0]*(m[1][1]*m[2][2]-m[1][2]*m[2][1])-m[0][1]*(m[1][0]*m[2][2]-m[1][2]*m[2][0])+m[0][2]*(m[1][0]*m[2][1]-m[1][1]*m[2][0]))
def det4(m):
  return sum((-1)**c*m[0][c]*det3([r[:c]+r[c+1:] for r in m[1:]]) for c in range(4))
sub=lambda a,b:[p-q for p,q in zip(a,b)]
dot=lambda a,b:sum(p*q for p,q in zip(a,b))
cross=lambda a,b:[a[1]*b[2]-a[2]*b[1],a[2]*b[0]-a[0]*b[2],a[0]*b[1]-a[1]*b[0]]
o2=lambda a,b,c:(a[0]-c[0])*(b[1]-c[1])-(a[1]-c[1])*(b[0]-c[0])
o3=lambda a,b,c,dd:dot(sub(dd,a),cross(sub(b,a),sub(c,a)))
ic=lambda a,b,c,dd:det3([sub(p,dd)+[dot(sub(p,dd),sub(p,dd))] for p in (a,b,c)])
isp=lambda a,b,c,dd,e:-det4([sub(p,e)+[dot(sub(p,e),sub(p,e))] for p in (a,b,c,dd)])
q=[x(17.3)]*2; r=[x(24.1),x(24.1)-3*F(1,2**48)]
b3=[x(17.3)]*3; c3=[x(24.1),x(24.1)-3*F(1,2**48),x(24.1)+5*F(1,2**48)]; d3=[x(-3.7),x(9.1),x(2.7)]
grid=lambda f,lo:''.join(sg(f(i,j)) for i in range(lo,lo+n) for j in range(lo,lo+n))
H=F(1,2)
g={'orient2d':grid(lambda i,j:o2([H+i*u,H+(j+237)*u],q,r),0),
'orient3d':grid(lambda i,j:o3([H+i*u,H+j*u,H-482*u],b3,c3,d3),0),
'incircle':grid(lambda i,j:ic([1,0],[0,1],[-1,0],[x(-0.28)+i*u,x(-0.96)+j*u]),-half),
'insphere':grid(lambda i,j:isp([1,0,0],[0,1,0],[-1,0,0],[0,0,1],[x(0.48)+i*u,x(0.6)+j*u,x(0.64)]),-half)}
grids=d['grids']
bad=0
for k,v in g.items():
  # The fixture's grids are run-length coded: '12-,3+,...'.
  ref=''.join(c*int(m) for m,c in re.findall(r'(\d+)([-+0])',grids[k]['signs'])); print(k, 'match' if ref==v else 'DIFF', v.count('0'), v.count('+'), v.count('-'))
  bad+=ref!=v
sys.exit(1 if bad else 0)
