const jwt=require('jsonwebtoken');const {User}=require('./models');
function auth(req,res,next){const h=req.headers.authorization||'';const token=h.startsWith('Bearer ')?h.slice(7):null;if(!token)return res.status(401).json({message:'Authentication required'});try{req.auth=jwt.verify(token,process.env.JWT_SECRET);next()}catch{return res.status(401).json({message:'Invalid or expired token'})}}
async function currentUser(req,res,next){try{req.user=await User.findById(req.auth.id);if(!req.user||req.user.status==='blocked')return res.status(403).json({message:'Account disabled'});next()}catch(e){next(e)}}
function roles(...allowed){return(req,res,next)=>allowed.includes(req.user.role)?next():res.status(403).json({message:'Forbidden for this role'})}
function verifySocket(socket,next){const token=socket.handshake.auth?.token;try{socket.user=jwt.verify(token,process.env.JWT_SECRET);next()}catch{next(new Error('Unauthorized socket connection'))}}
module.exports={auth,currentUser,roles,verifySocket};
